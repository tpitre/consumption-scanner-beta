import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const decoding = new TextDecoder('utf-8', { fatal: true });
const maxBuffer = 256 * 1024 * 1024;

export function within(root: string, file: string) {
  const path = relative(root, file);
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}

// Read Git's exact index through a private copied index and object directory.
// This avoids checkout filters, export-ignore rules, working-tree changes and
// writes to the project's index or objects, including with a partial commit.
export function withGitIndex<T>(root: string, run: (treeRoot: string, tree: string) => T): T {
  const environment = {
    ...process.env,
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: '',
    GIT_NO_REPLACE_OBJECTS: '1',
  };
  function git(args: string[], env = environment, input?: string) {
    try {
      const settings = ['-c', 'core.fsmonitor=false'];
      if (args[0] === 'write-tree') settings.push('-c', 'core.splitIndex=false');
      return execFileSync('git', ['-C', root, ...settings, ...args], {
        env,
        input,
        maxBuffer,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      const e = error as { stderr?: Buffer; message?: string };
      throw new Error(
        'Unable to read the Git index (' +
          args[0] +
          '). ' +
          (e.stderr?.toString().trim() || e.message),
      );
    }
  }
  const text = (args: string[]) => decoding.decode(git(args)).replace(/\r?\n$/, '');
  const repo = realpathSync(text(['rev-parse', '--show-toplevel']));
  if (realpathSync(root) !== repo)
    throw new Error('--staged requires the Git repository root as the scan directory.');
  if (text(['rev-parse', '--shared-index-path']))
    throw new Error(
      '--staged does not support a split Git index. Use a clean CI checkout or a working-tree check.',
    );
  const index = text(['rev-parse', '--path-format=absolute', '--git-path', 'index']);
  const objects = text(['rev-parse', '--path-format=absolute', '--git-path', 'objects']);
  const temp = mkdtempSync(join(tmpdir(), 'dsconsume-index-'));
  try {
    const privateIndex = join(temp, 'index');
    const privateObjects = join(temp, 'objects');
    const treeRoot = join(temp, 'source');
    mkdirSync(privateObjects);
    mkdirSync(treeRoot);
    copyFileSync(index, privateIndex);
    const env = {
      ...environment,
      GIT_INDEX_FILE: privateIndex,
      GIT_OBJECT_DIRECTORY: privateObjects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: [
        JSON.stringify(objects),
        process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES,
      ]
        .filter(Boolean)
        .join(delimiter),
    };
    if (decoding.decode(git(['rev-parse', '--shared-index-path'], env)).trim())
      throw new Error(
        '--staged does not support a split Git index. Use a clean CI checkout or a working-tree check.',
      );
    const tree = decoding.decode(git(['write-tree'], env)).trim();
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree)) throw new Error('Invalid Git tree ID.');
    const listing = decoding.decode(git(['ls-tree', '-r', '-z', tree], env)).split('\0');
    if (listing.pop() !== '') throw new Error('Incomplete Git tree listing.');
    const entries = listing.map((line) => {
      const tab = line.indexOf('\t');
      const [mode, type, oid] = line.slice(0, tab).split(' ');
      const path = line.slice(tab + 1);
      if (tab < 0 || !oid || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid))
        throw new Error('Invalid Git tree entry.');
      if (type !== 'blob' || !['100644', '100755'].includes(mode!))
        throw new Error('--staged cannot materialize tracked links or submodules: ' + path);
      const parts = path.split('/');
      if (
        parts.some(
          (part) =>
            !part ||
            part === '.' ||
            part === '..' ||
            part.toLowerCase() === '.git' ||
            (process.platform === 'win32' &&
              (/[\\:*?"<>|\u0000-\u001f]/.test(part) ||
                /[. ]$/.test(part) ||
                /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))),
        )
      )
        throw new Error('Unsupported tracked path: ' + path);
      const file = resolve(treeRoot, ...parts);
      if (!within(treeRoot, file)) throw new Error('Tracked path leaves the private snapshot.');
      return { oid, file };
    });
    // Batch reads bound process overhead without materializing an unbounded
    // output buffer. The CLI refuses oversized batches rather than truncating.
    for (let i = 0; i < entries.length; i += 64) {
      const batch = entries.slice(i, i + 64);
      const bytes = git(
        ['cat-file', '--batch'],
        env,
        batch.map((entry) => entry.oid + '\n').join(''),
      );
      let cursor = 0;
      for (const entry of batch) {
        const end = bytes.indexOf(10, cursor);
        if (end < 0) throw new Error('Incomplete Git blob header.');
        const [oid, kind, length] = bytes.subarray(cursor, end).toString('ascii').split(' ');
        const size = Number(length);
        cursor = end + 1;
        if (
          oid !== entry.oid ||
          kind !== 'blob' ||
          !Number.isSafeInteger(size) ||
          size < 0 ||
          cursor + size >= bytes.length ||
          bytes[cursor + size] !== 10
        )
          throw new Error('Invalid or unavailable Git blob: ' + entry.oid);
        mkdirSync(dirname(entry.file), { recursive: true });
        writeFileSync(entry.file, bytes.subarray(cursor, cursor + size), {
          flag: 'wx',
          mode: 0o600,
        });
        cursor += size + 1;
      }
      if (cursor !== bytes.length) throw new Error('Unexpected data after Git blobs.');
    }
    return run(treeRoot, tree);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
