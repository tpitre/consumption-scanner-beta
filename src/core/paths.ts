import { lstatSync } from 'node:fs';
import { dirname, join, parse, resolve, sep } from 'node:path';

// resolve() erases link/.. before the filesystem can follow the link. Check
// each directory we back out of while the original spelling is still intact.
export function checkPath(value: string, kind: 'directory' | 'file', base = process.cwd()) {
  const { root } = parse(value);
  const parts = value.slice(root.length).split(sep === '\\' ? /[\\/]/ : '/');
  if (!value || (kind === 'file' && ['', '.', '..'].includes(parts.at(-1)!)))
    throw new Error('Supply a nonempty ' + kind + ' path with the intended name.');
  if (!parts.includes('..')) return;
  let current = resolve(base, root);
  for (const part of parts) {
    if (part === '..') {
      if (!lstatSync(current, { throwIfNoEntry: false })?.isDirectory())
        throw new Error(
          'Cannot use .. to leave a link, missing directory or file. Use a direct path instead.',
        );
      current = dirname(current);
    } else if (part && part !== '.') current = join(current, part);
  }
}
