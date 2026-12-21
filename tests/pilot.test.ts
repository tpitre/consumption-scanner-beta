import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { runNode } from './cli-process.js';

const cli = resolve('dist/cli.js');
const runner = resolve('tests/cli-process.js');
const command = 'exec "$NODE" "$RUNNER" "$CLI" "$@"\n';
const trials: string[] = [];

function directory() {
  return realpathSync(mkdtempSync(join(tmpdir(), 'scanner pilot ')));
}

function trial() {
  const cwd = directory();
  trials.push(cwd);
  return cwd;
}

afterEach(() => {
  for (const cwd of trials.splice(0)) rmSync(cwd, { recursive: true, force: true });
});

describe.skipIf(process.platform === 'win32')('first run in an existing installation', () => {
  function example(file: string, text: string) {
    return readFileSync(file, 'utf8')
      .split('```sh\n')
      .slice(1)
      .map((block) => block.split('\n```')[0]!)
      .find((block) => block.includes(text))!;
  }

  function setup() {
    const cwd = trial();
    const file = (name: string) => join(cwd, name);
    mkdirSync(file('node_modules/.bin'), { recursive: true });
    symlinkSync(resolve('.'), file('node_modules/consumption-scanner'), 'dir');
    const bin = file('node_modules/.bin/dsconsume');
    writeFileSync(bin, '#!/bin/sh\n' + command, { mode: 0o755 });
    function run(script: string) {
      const r = spawnSync('/bin/sh', ['-c', 'umask 022\n' + script], {
        cwd,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, NODE: process.execPath, CLI: cli, RUNNER: runner },
      });
      expect(r.stderr).not.toContain('Pilot command failed');
      if (r.error) throw r.error;
      return r;
    }
    return { file, run, bin };
  }

  it.each(['README.md', 'PILOT.md'])(
    'keeps %s practice separate and refuses a rerun',
    (guide) => {
      const { file, run } = setup();
      writeFileSync(file('saved.json'), 'team mapping');
      symlinkSync('saved.json', file('product.json'));
      writeFileSync(file('example.html'), 'prior review');
      const script = example(guide, 'kit=./node_modules/consumption-scanner');
      const first = run(script);
      expect(readFileSync(file('saved.json'), 'utf8')).toBe('team mapping');
      expect(readFileSync(file('example.html'), 'utf8')).toBe('prior review');
      expect(first.status, first.stderr).toBe(0);
      expect(statSync(file('practice')).mode & 0o777).toBe(0o700);
      const report = file('practice/example.json');
      expect(JSON.parse(readFileSync(report, 'utf8')).totals).toMatchObject({
        dsInstances: 4,
        rawEquivalents: 2,
      });
      writeFileSync(report, 'retained report');
      expect(run(script).status).toBe(1);
      expect(readFileSync(report, 'utf8')).toBe('retained report');
    },
    45000,
  );

  it('stops the README example if direct inspection fails', () => {
    const { file, run, bin } = setup();
    writeFileSync(bin, '#!/bin/sh\nif test "$1" = inspect; then exit 12; fi\n' + command);
    const r = run(example('README.md', 'kit=./node_modules/consumption-scanner'));
    expect(r.status).toBe(12);
    expect(existsSync(file('product.json'))).toBe(false);
    expect(existsSync(file('practice/example.json'))).toBe(false);
  }, 20000);

  it('does not replace a team mapping when copying the MUI starter twice', () => {
    const { file, run } = setup();
    mkdirSync(file('inputs'));
    const script = example('PILOT.md', './node_modules/consumption-scanner/manifests/mui.json');
    expect(run(script).status).toBe(0);
    const mapping = file('inputs/product.json');
    expect(readFileSync(mapping)).toEqual(readFileSync('manifests/mui.json'));
    writeFileSync(mapping, 'team mapping');
    expect(run(script).status).toBe(1);
    expect(readFileSync(mapping, 'utf8')).toBe('team mapping');
  });

  it('leaves the product root intact after the README practice scan', () => {
    const { run } = setup();
    const practice = example('README.md', 'kit=./node_modules/consumption-scanner');
    const r = run(`app='my product'\n${practice} && printf '\\nroot=%s\\n' "$app"`);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim().split('\n').at(-1)).toBe('root=my product');
  }, 35000);

  it('isolates the token example and refuses to repeat over an existing report', () => {
    const { file, run } = setup();
    const script = example('README.md', '--tokens "$kit/fixtures/shop.tokens.json"');
    const r = run(script);
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(file('example-tokens.json'))).toBe(false);
    const dir = file('token-practice');
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    const report = join(dir, 'example-tokens.json');
    expect(JSON.parse(readFileSync(report, 'utf8')).tokens.totals).toMatchObject({
      tokenized: 2,
      hardcoded: 4,
    });
    writeFileSync(report, 'keep this report');
    expect(run(script).status).toBe(1);
    expect(readFileSync(report, 'utf8')).toBe('keep this report');
  }, 20000);

  it('uses the saved later tree for follow-up imports and refuses a missing record', () => {
    const { file, run } = setup();
    for (const name of ['Earlier', 'Later']) {
      mkdirSync(file(name));
      writeFileSync(
        file(name + '/Page.tsx'),
        `import { ${name} } from '@team/ui'; export const page = <${name} />;`,
      );
    }
    mkdirSync(file('inputs'));
    mkdirSync(file('after'));
    writeFileSync(file('inputs/root.txt'), file('Earlier') + '\n');
    writeFileSync(file('after/root.txt'), file('Later') + '\n');
    const before = example('PILOT.md', 'direct-before.txt');
    const after = before.includes("revision='before'")
      ? before.replace("revision='before'", "revision='after'")
      : before.replace('direct-before.txt', 'direct-after.txt');
    expect(run(before).status).toBe(0);
    expect(run(after).status).toBe(0);
    expect(readFileSync(file('direct-before.txt'), 'utf8')).toContain('Earlier');
    const result = readFileSync(file('direct-after.txt'), 'utf8');
    expect(result).toContain('Later');
    expect(result).not.toContain('Earlier');
    rmSync(file('after/root.txt'));
    rmSync(file('direct-after.txt'));
    expect(run(after).status).not.toBe(0);
    expect(existsSync(file('direct-after.txt'))).toBe(false);
  }, 25000);
});

it('prints the package version alone without scanning or writing', () => {
  const cwd = trial();
  const result = runNode([cli, '--version'], cwd);
  expect(result.status).toBe(0);
  expect(result.stdout).toBe(JSON.parse(readFileSync('package.json', 'utf8')).version + '\n');
  expect(result.stderr).toBe('');
  expect(readdirSync(cwd)).toEqual([]);
}, 20_000);

it('does not silently skip a scan when --version is mixed with other arguments', () => {
  const cwd = trial();
  const args = [cli, 'scan', '--version', '-m', resolve('fixtures/acme.json')];
  const result = runNode(args, cwd);
  expect(result.status).toBe(1);
  expect(readdirSync(cwd)).toEqual([]);
}, 20_000);

describe.skipIf(process.platform === 'win32')('POSIX pilot root selection', () => {
  function run(app: string) {
    const cwd = trial();
    const bin = join(cwd, 'node_modules/.bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'dsconsume'), '#!/bin/sh\n' + command, { mode: 0o755 });
    for (const [dir, tag] of [
      ['-my app', 'Approved'],
      ['other/-my app', 'Other'],
    ] as const) {
      mkdirSync(join(cwd, dir), { recursive: true });
      writeFileSync(
        join(cwd, dir, 'entry.jsx'),
        `import { ${tag} } from '@team/ui'; export const view = <${tag}/>;`,
      );
    }
    mkdirSync(join(cwd, 'real'));
    mkdirSync(join(cwd, 'other/real'));
    symlinkSync('other/real', join(cwd, 'jump'));
    const setup = readFileSync('PILOT.md', 'utf8')
      .split('```sh\n')
      .find((block) => block.startsWith("app='/path/to/approved-product'"))!
      .split('\n```')[0]!
      .replace('/path/to/approved-product', app);
    const env = { ...process.env, NODE: process.execPath, CLI: cli, RUNNER: runner };
    const result = spawnSync('/bin/sh', ['-c', setup], { cwd, env, encoding: 'utf8' });
    expect(result.stderr).not.toContain('Pilot command failed');
    return { cwd, ...result };
  }

  it('refuses to inspect or record either result of symlink/..', () => {
    const r = run('jump/../-my app');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Cannot use ..');
    expect(r.stdout).toBe('');
    for (const file of ['root.txt', 'seed.txt'])
      expect(existsSync(join(r.cwd, 'inputs', file))).toBe(false);
  }, 20_000);

  it.each(['real/../-my app', '-my app'])(
    'inspects and saves the intended root for %s',
    (app) => {
      const r = run(app);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('Approved');
      expect(r.stdout).not.toContain('Other');
      expect(readFileSync(join(r.cwd, 'inputs/root.txt'), 'utf8')).toBe(
        join(r.cwd, '-my app') + '\n',
      );
      expect(readFileSync(join(r.cwd, 'inputs/seed.txt'), 'utf8')).toBe('first-review-01\n');
    },
    20_000,
  );

  it.each([false, true])(
    'exports the direct inventory from a fresh shell without overwriting it (include e2e %s)',
    (include) => {
      const { cwd, status, stderr } = run('-my app');
      expect(status, stderr).toBe(0);
      const app = join(cwd, '-my app');
      mkdirSync(join(app, 'src/e2e'), { recursive: true });
      writeFileSync(
        join(app, 'src/e2e/Step.tsx'),
        "import { Step } from '@team/ui'; export const view = <Step/>;",
      );
      const direct = readFileSync('PILOT.md', 'utf8')
        .split('`')
        .find((text) => text.includes('direct-before.txt') && text.includes('--limit 100'))!
        .replace(/^sh\n/, '');
      const script = include
        ? direct.replace('--limit 100', '--limit 100 --include-default-dir src/e2e')
        : direct;
      function save() {
        const result = spawnSync('/bin/sh', ['-c', script], {
          cwd,
          env: { PATH: process.env.PATH, NODE: process.execPath, CLI: cli, RUNNER: runner },
          encoding: 'utf8',
        });
        if (result.error) throw result.error;
        expect(result.stderr).not.toContain('Pilot command failed');
        return result;
      }
      const first = save();
      expect(first.status, first.stderr).toBe(0);
      const file = join(cwd, 'direct-before.txt');
      const saved = readFileSync(file, 'utf8');
      expect(saved).toContain('Approved');
      expect(saved).not.toContain('Other');
      expect(saved.includes('Step')).toBe(include);
      writeFileSync(join(app, 'entry.jsx'), 'export const view = null;');
      expect(save().status).toBeGreaterThan(0);
      expect(readFileSync(file, 'utf8')).toBe(saved);
    },
    20_000,
  );
});

describe.skipIf(process.platform === 'win32')('pilot worksheet recheck', () => {
  const guide = readFileSync('PILOT.md', 'utf8');
  function block(section: string) {
    return guide.split(section)[1]!.split('```sh\n')[1]!.split('\n```')[0]!;
  }
  const recheck = block('### Optional check before restoring');
  const outputs = ['usage.json', 'review.html', 'sites.json', 'inventory.txt'];

  const source =
    'import { Button } from "@acme/ds"; export const view = <Button style={{width: 12}}/>';

  function session(cwd: string) {
    const file = (name: string) => join(cwd, name);
    function run(script: string, commands: string[]) {
      const trace = file('commands.txt');
      writeFileSync(trace, '');
      const result = spawnSync('/bin/sh', ['-eu', '-c', script], {
        cwd,
        env: {
          PATH: process.env.PATH,
          NODE: process.execPath,
          CLI: cli,
          RUNNER: runner,
          TRACE: trace,
        },
        encoding: 'utf8',
      });
      if (result.error) throw result.error;
      expect(result.stderr).not.toContain('Pilot command failed');
      expect(readFileSync(trace, 'utf8').split('\n').filter(Boolean), result.stderr).toEqual(
        commands,
      );
      return result;
    }
    return { file, run };
  }

  function capture(cwd: string, tokens: boolean, aliases: boolean, seed = 'fixed review') {
    const { file, run } = session(cwd);
    const bin = file('node_modules/.bin/dsconsume');
    mkdirSync(file('node_modules/.bin'), { recursive: true });
    writeFileSync(bin, '#!/bin/sh\necho "$1" >> "$TRACE"\n' + command, { mode: 0o755 });
    mkdirSync(file('test app'));
    mkdirSync(file('inputs'));
    if (aliases) {
      for (let i = 1; i <= 6; i++) {
        const dir = 'test app/area-' + i;
        mkdirSync(file(dir));
        writeFileSync(
          file(dir + '/package.json'),
          JSON.stringify({ name: 'area-' + i, dependencies: { ['ds' + i]: 'npm:@acme/ds@1.0.0' } }),
        );
        writeFileSync(file(dir + '/View.tsx'), source.replace('@acme/ds', 'ds' + i));
      }
    } else writeFileSync(file('test app/View.tsx'), source);
    writeFileSync(file('inputs/root.txt'), file('test app') + '\n');
    writeFileSync(file('inputs/seed.txt'), seed + '\n');
    writeFileSync(file('inputs/product.json'), readFileSync('fixtures/acme.json'));
    if (tokens)
      writeFileSync(file('inputs/catalog.json'), readFileSync('fixtures/shop.tokens.json'));

    const setup = block('## 3. Capture the baseline').replace(
      '--review before/review.html',
      '--review before/review.html --sites before/sites.json',
    );
    const first = run(setup, ['inspect', 'scan']);
    expect(first.status, first.stderr).toBe(0);
    const original = outputs.map((name) => readFileSync(file('before/' + name)));
    expect(!!JSON.parse(original[0]!.toString()).tokens).toBe(tokens);
    return original;
  }

  // Three cases never change the product. Copy only the trial files and keep
  // both root.txt files pointing at the exact product used for the capture.
  // Mutations of the source or alias metadata always get their own product.
  let shared: { cwd: string; original: Buffer[] } | undefined;
  afterAll(() => {
    if (shared) rmSync(shared.cwd, { recursive: true, force: true });
  });

  function baseline(variant: 'plain' | 'tokens' | 'aliases' | 'edit' = 'plain') {
    const cwd = trial();
    if (variant !== 'plain') {
      const original = capture(cwd, variant === 'tokens', variant === 'aliases');
      return { ...session(cwd), original };
    }
    if (!shared) {
      const root = directory();
      try {
        shared = { cwd: root, original: capture(root, false, false) };
      } catch (error) {
        rmSync(root, { recursive: true, force: true });
        throw error;
      }
    }
    for (const name of ['node_modules', 'inputs', 'before'])
      cpSync(join(shared.cwd, name), join(cwd, name), { recursive: true });
    return { ...session(cwd), original: shared.original };
  }

  const rescan = ['--version', 'inspect', 'scan'];
  it.each([false, true])(
    'rescans from one fresh shell and refuses reuse (catalog %s)',
    (tokens) => {
      const { file, run, original } = baseline(tokens ? 'tokens' : 'plain');
      const result = run(recheck, rescan);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('All four files match.');
      const stale = run(recheck, ['--version']);
      expect(stale.status).toBe(1);
      expect(stale.stdout).not.toContain('All four files match.');
      for (const folder of ['before', 'recheck'])
        expect(outputs.map((name) => readFileSync(file(folder + '/' + name)))).toEqual(original);
    },
    35_000,
  );

  it('keeps a dash-prefixed seed through the baseline, recheck and follow-up', () => {
    const cwd = trial();
    const seed = '-first-review';
    capture(cwd, false, false, seed);
    const { file, run } = session(cwd);
    const repeated = run(recheck, rescan);
    expect(repeated.status, repeated.stderr).toBe(0);
    const followUp = run(block('## 5. Test a decision and follow up'), ['inspect', 'scan']);
    expect(followUp.status, followUp.stderr).toBe(0);
    expect(readFileSync(file('after/root.txt'))).toEqual(
      readFileSync(file('before/inputs/root.txt')),
    );
    for (const folder of ['before', 'recheck', 'after']) {
      const html = readFileSync(file(folder + '/review.html'), 'utf8');
      const payload = JSON.parse(html.split('id="scan">')[1]!.split('</script>')[0]!);
      expect(payload.seed).toBe(seed);
      expect(payload.sample).toEqual([0]);
    }
  }, 40_000);

  it('checks the sixth package alias even when all three scan files match', () => {
    const { file, run, original } = baseline('aliases');
    const metadata = file('test app/area-6/package.json');
    const saved = readFileSync(file('before/inventory.txt'), 'utf8');
    expect(saved).toContain('ds6');
    writeFileSync(metadata, readFileSync(metadata, 'utf8').replace('1.0.0', '2.0.0'));
    const result = run(recheck, rescan);
    for (const [index, n] of outputs.slice(0, 3).entries()) {
      expect(readFileSync(file('recheck/' + n))).toEqual(original[index]);
    }
    expect(readFileSync(file('before/inventory.txt'), 'utf8')).toBe(saved);
    expect(result.status).toBe(1);
    expect(readFileSync(file('recheck/inventory.txt'), 'utf8')).not.toEqual(saved);
  }, 30_000);

  it('refuses a linked or missing baseline inventory before writing', () => {
    const { file, run } = baseline();
    rmSync(file('before/inventory.txt'));
    for (const linked of [false, true]) {
      if (linked) symlinkSync('usage.json', file('before/inventory.txt'));
      const r = run(recheck, []);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('before/inventory.txt');
      expect(existsSync(file('recheck'))).toBe(false);
    }
  }, 20_000);

  it('checks parsed source even when the report and page still match', () => {
    const { file, run, original } = baseline('edit');
    writeFileSync(file('test app/View.tsx'), source + '\n// unrelated edit\n');
    const result = run(recheck, rescan);
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain('All four files match.');
    expect(readFileSync(file('recheck/usage.json'))).toEqual(original[0]);
    expect(readFileSync(file('recheck/review.html'))).toEqual(original[1]);
    expect(readFileSync(file('recheck/sites.json'))).not.toEqual(original[2]);
    expect(outputs.map((name) => readFileSync(file('before/' + name)))).toEqual(original);
  }, 30_000);

  it('refuses changed inputs, links and missing files before rescanning', () => {
    const { file, run } = baseline();
    function refused(reason: string) {
      const result = run(recheck, []);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(reason);
      expect(result.stdout).not.toContain('All four files match.');
      expect(existsSync(file('recheck'))).toBe(false);
    }
    writeFileSync(file('inputs/seed.txt'), 'other\n');
    refused('Trial inputs');
    writeFileSync(file('inputs/seed.txt'), 'fixed review\n');
    symlinkSync('product.json', file('inputs/catalog.json'));
    refused('inputs/catalog.json');
    rmSync(file('inputs/catalog.json'));
    rmSync(file('before/sites.json'));
    refused('before/sites.json');
    symlinkSync('usage.json', file('before/sites.json'));
    refused('before/sites.json');
  }, 20_000);
});
