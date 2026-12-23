import {
  closeSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmdirSync,
  openSync,
  lstatSync,
  readFileSync,
  renameSync,
  writeFileSync,
  unlinkSync,
  realpathSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { SiteInventory } from '../scan.js';
import { anyReportSchema, type Report } from '../core/report.js';

export const marker = '<!doctype html>\n<!-- dsconsume local review v1 -->';

// Resolve existing parent links before creating anything. A missing output must
// never turn into a directory just because another output is nested below it.
function outputPath(path: string) {
  const file = resolve(path);
  let parent = dirname(file);
  while (!lstatSync(parent, { throwIfNoEntry: false }) && parent !== dirname(parent)) {
    parent = dirname(parent);
  }
  // A symlink target can itself contain another link followed by "..".
  // Follow it in filesystem order, without lexically collapsing the target.
  return resolve(realpathSync.native(parent), relative(parent, file));
}

function checkDistinct(files: string[]) {
  const keys = files.map((file) => file.normalize('NFC').toLowerCase());
  for (const [i, key] of keys.entries()) {
    if (keys.some((other, j) => i !== j && (key === other || key.startsWith(other + sep))))
      throw new Error(
        'Use distinct report and review paths and a new --sites file. Do not nest outputs inside each other.',
      );
  }
}

function fingerprint(path: string) {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isFile()) throw new Error('Expected a regular file at ' + path);
  return { dev: stat.dev, ino: stat.ino, bytes: readFileSync(path) };
}

type Snapshot = ReturnType<typeof fingerprint>;

function confirm(path: string, expected: Snapshot) {
  const actual = fingerprint(path);
  if (
    actual.dev !== expected.dev ||
    actual.ino !== expected.ino ||
    !actual.bytes.equals(expected.bytes)
  )
    throw new Error('File changed during output at ' + path);
}

function validate(file: string, review: boolean) {
  try {
    const original = fingerprint(file);
    const previous = original.bytes.toString('utf8');
    const isReport = review
      ? previous.startsWith(marker)
      : anyReportSchema.safeParse(JSON.parse(previous)).success;
    if (!isReport) throw new Error();
    return original;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw new Error('Cannot replace an unreadable file or unrelated content at ' + file);
  }
}

// A failed write must leave prior files intact and remove only our own staging file.
function stage(file: string, content: string, temps: Set<string>) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  const fd = openSync(temp, 'wx', 0o600);
  temps.add(temp);
  try {
    writeFileSync(fd, content);
  } finally {
    closeSync(fd);
  }
  return temp;
}

type Output = { file: string; staged: string; prior?: Snapshot };
type Change = Output & { folder: string; saved?: string; installed?: Snapshot };

// Only opt-in runs require hard links. Move originals aside in private sibling
// directories. Both installation and restoration must refuse a new occupant.
function commitWithSites(outputs: Output[], sites: Output) {
  const changes: Change[] = [];
  const issues: string[] = [];
  let failure: unknown;
  try {
    // A filesystem that cannot link the new report may also prevent restoring
    // the old one. Probe every report directory before moving any original.
    for (const output of outputs) {
      const folder = mkdtempSync(output.file + '.recovery-');
      changes.push({ ...output, folder });
      const probe = join(folder, 'probe');
      linkSync(output.staged, probe);
      unlinkSync(probe);
    }
    for (const change of changes) {
      const { file, staged, prior } = change;
      if (prior) {
        confirm(file, prior);
        const saved = join(change.folder, 'previous');
        renameSync(file, saved);
        change.saved = saved;
        confirm(saved, prior);
      }
      const next = fingerprint(staged);
      linkSync(staged, file);
      change.installed = next;
    }
    for (const change of changes) {
      confirm(change.file, change.installed!);
      if (change.saved) confirm(change.saved, change.prior!);
    }
    linkSync(sites.staged, sites.file);
  } catch (error) {
    failure = error;
  }

  // Never unlink or overwrite a competing file. Check again after moving our
  // output aside, in case a different file appeared between check and rename.
  for (const { file, folder, saved, installed } of changes.reverse()) {
    try {
      if (failure) {
        if (installed) {
          confirm(file, installed);
          const withdrawn = join(folder, 'withdrawn');
          renameSync(file, withdrawn);
          confirm(withdrawn, installed);
          unlinkSync(withdrawn);
        }
        if (saved) linkSync(saved, file);
      }
      if (saved) unlinkSync(saved);
      rmdirSync(folder);
    } catch (error) {
      issues.push(folder + ' (' + String(error) + ')');
    }
  }
  if (issues.length)
    throw new Error(
      (failure ? String(failure) + '. ' : '') +
        'Recovery required. Keep all files and inspect these private folders before retrying: ' +
        issues.join(', '),
    );
  if (failure)
    throw new Error(
      String(failure) + '. Could not save the --sites output set. Retry in a fresh directory.',
    );
}

export function writeReport(
  path: string,
  report: Report,
  review?: { path: string; html: string },
  locations?: { path: string; inventory: SiteInventory },
): void {
  const file = outputPath(path);
  const html = review && outputPath(review.path);
  const target = locations && outputPath(locations.path);
  checkDistinct([file, ...(html ? [html] : []), ...(target ? [target] : [])]);
  const prior = validate(file, false);
  const previousReview = html ? validate(html, true) : undefined;
  if (target && lstatSync(target, { throwIfNoEntry: false }))
    throw new Error('Use a new --sites file. Existing files and links are refused.');

  const json = JSON.stringify(report, null, 2) + '\n';
  const temps = new Set<string>();
  let problem: unknown;
  try {
    const stagedReport = stage(file, json, temps);
    const stagedReview = html && review && stage(html, review.html, temps);
    if (target && locations) {
      const data = {
        format: 1,
        reportSha256: createHash('sha256').update(json).digest('hex'),
        ...locations.inventory,
      };
      const staged = stage(target, JSON.stringify(data, null, 2) + '\n', temps);
      const reports: Output[] = [{ file, staged: stagedReport, prior }];
      if (html && stagedReview)
        reports.push({ file: html, staged: stagedReview, prior: previousReview });
      commitWithSites(reports, { file: target, staged });
      return;
    }
    // Each replacement is atomic. The group is not a filesystem transaction.
    try {
      renameSync(stagedReport, file);
      temps.delete(stagedReport);
      if (html && stagedReview) {
        renameSync(stagedReview, html);
        temps.delete(stagedReview);
      }
    } catch (error) {
      throw new Error(
        String(error) +
          '. Some outputs may have changed. Discard the set and retry in a fresh directory.',
      );
    }
  } catch (error) {
    problem = error;
    throw error;
  } finally {
    const leftovers: string[] = [];
    for (const temp of temps) {
      try {
        unlinkSync(temp);
      } catch {
        leftovers.push(temp);
      }
    }
    if (leftovers.length)
      throw new Error(
        (problem ? String(problem) + '. ' : '') +
          'Check the output set. Private staging files may remain at ' +
          leftovers.join(', '),
      );
  }
}

/** Write a new private baseline without replacing an existing name (including a link). */
export function writeBaselineFile(path: string, content: string) {
  const file = outputPath(path);
  if (lstatSync(file, { throwIfNoEntry: false }))
    throw new Error('Use a new baseline file. Existing files and links are refused.');
  const temps = new Set<string>();
  try {
    const staged = stage(file, content, temps);
    linkSync(staged, file);
  } finally {
    for (const temp of temps) unlinkSync(temp);
  }
}
