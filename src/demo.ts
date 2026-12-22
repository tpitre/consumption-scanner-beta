import { cpSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { readManifest } from './core/manifest.js';
import { writeReport } from './reporters/json.js';
import { renderReview } from './reporters/review.js';
import { scanWithScope } from './scan.js';

export function runDemo() {
  const directory = mkdtempSync(join(process.cwd(), 'consumption-scanner-demo-'));
  const source = join(directory, 'source');
  const manifestPath = join(directory, 'manifest.json');
  const jsonPath = join(directory, 'report.json');
  const reviewPath = join(directory, 'review.html');
  try {
    cpSync(new URL('../fixtures/team-demo/product/', import.meta.url), source, {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
    cpSync(new URL('../fixtures/team-demo/manifest.json', import.meta.url), manifestPath, {
      force: false,
      errorOnExist: true,
    });
    const { report, scope } = scanWithScope(source, readManifest(manifestPath), 1, directory);
    writeReport(jsonPath, report, {
      path: reviewPath,
      html: renderReview(report, scope, 'team-rollout-01'),
    });
    console.log(
      stripVTControlCharacters(
        'Fictional product scan complete.\nOpen this report in your browser:\n' +
          reviewPath +
          '\n\nExample source: ' +
          source,
      ),
    );
  } catch (error) {
    throw new Error('Demo could not finish in ' + directory + ': ' + String(error), {
      cause: error,
    });
  }
}
