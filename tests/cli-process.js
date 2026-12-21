// @ts-check
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// A synchronous child blocks Vitest's timer. Stop it at the process boundary,
// including in the fresh shells used for the pilot guide.
// The CLI tests allow 5s for setup plus 5s per cold launch, with at
// least one full 15s command window. Other tests keep Vitest's default.
const commandLimit = 15_000;

/**
 * @param {string[]} args
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} [env]
 * @param {number} [timeout]
 */
export function runNode(args, cwd, env = process.env, timeout = commandLimit) {
  const start = performance.now();
  const result = spawnSync(process.execPath, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout,
    killSignal: 'SIGKILL',
  });
  if (result.error || result.signal || result.status === null) {
    const op = args.find((a) => ['--version', 'scan', 'inspect', '-e'].includes(a)) ?? 'command';
    const reason =
      /** @type {NodeJS.ErrnoException | undefined} */ (result.error)?.code ?? 'interrupted';
    const elapsed = Math.round(performance.now() - start);
    throw new Error(
      `Node ${op}: ${reason} after ${elapsed} ms (limit ${timeout} ms, signal ${result.signal})`,
    );
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** @param {string[]} args @param {string} cwd */
export function successfulNode(args, cwd) {
  const result = runNode(args, cwd);
  if (result.status !== 0) throw new Error(`CLI exited ${result.status}: ${result.stderr}`);
  return result.stdout;
}

// Test-only .bin/dsconsume shim. Keep ordinary CLI refusals (exit 1) distinct
// from a timeout or a failed launch, even inside a shell expecting a refusal.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = runNode(process.argv.slice(2), process.cwd());
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    process.exitCode = result.status;
  } catch (error) {
    console.error('Pilot command failed', error instanceof Error ? error.message : error);
    process.exitCode = 125;
  }
}
