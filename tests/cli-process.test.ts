import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { runNode, successfulNode } from './cli-process.js';

it('keeps a CLI refusal distinct from a launch failure', () => {
  const result = runNode(['-e', 'console.error("refused"); process.exitCode = 1'], process.cwd());
  expect(result.status).toBe(1);
  expect(result.stderr).toBe('refused\n');
  expect(result.stdout).toBe('');
  expect(() => successfulNode(['-e', 'process.exitCode = 1'], process.cwd())).toThrow(
    'CLI exited 1',
  );
  expect(() => runNode(['-e', ''], 'package.json/invalid')).toThrow(/ENOENT|ENOTDIR/);
});

it('kills a stuck command and names the deadline without echoing private arguments', () => {
  expect(() =>
    runNode(['-e', 'setInterval(() => {}, 1000)', 'private'], process.cwd(), {}, 75),
  ).toThrow(/^Node -e: ETIMEDOUT after \d+ ms \(limit 75 ms, signal SIGKILL\)$/);
});

it.skipIf(process.platform === 'win32')(
  'reports an interrupted pilot command separately from a refusal',
  () => {
    const shim = resolve('tests/cli-process.js');
    const result = runNode([shim, '-e', "process.kill(process.pid, 'SIGTERM')"], process.cwd());
    expect(result.status).toBe(125);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Pilot command failed Node -e: interrupted');
    expect(result.stderr).toContain('signal SIGTERM');
  },
  20_000,
);
