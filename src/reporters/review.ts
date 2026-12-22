import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { Report } from '../core/report.js';
import { sampleIndices } from '../core/draw.js';
import type { Scope } from '../core/scope.js';
import { marker } from './json.js';
import { priority } from './terminal.js';

function asset(name: string) {
  return readFileSync(new URL('../../review/' + name, import.meta.url), 'utf8');
}

export function renderReview(report: Report, scope: Scope, seed = 'dsconsume-01') {
  const { scannerVersion, manifest, coverage, totals, components, findings } = report;
  const tokens = report.schemaVersion === '2.0.0' ? report.tokens : undefined;
  const items = [...findings, ...(tokens?.findings ?? [])];
  const data = {
    scannerVersion,
    packages: manifest.packages,
    coverage,
    totals,
    components,
    scope,
    tokens: tokens && { totals: tokens.totals, stylesheets: tokens.stylesheets },
    items,
    seed,
    order: items.map((_, i) => i).sort((i, j) => priority(items[i]!) - priority(items[j]!)),
    sample: sampleIndices(findings.length, seed),
    tokenSample: sampleIndices(items.length - findings.length, seed).map(
      (i) => i + findings.length,
    ),
  };
  // Untrusted source text must never form markup, including closing script tags.
  const json = JSON.stringify(data).replaceAll('<', '\\u003c');
  // Keep the local worksheet bound to the report, manifest, scope and exact draw.
  // This identifier is deliberately absent from the aggregate feedback download.
  const key = createHash('sha256')
    .update(JSON.stringify(report))
    .update('\n')
    .update(json)
    .digest('hex');
  const script = [asset('review.js'), asset('worksheet.js')].join('\n').replaceAll('\r\n', '\n');
  const hash = createHash('sha256').update(script).digest('base64');
  const font = readFileSync(new URL('../../review/PlusJakartaSans.ttf', import.meta.url));
  const fontStyle =
    '/*\n' +
    asset('PlusJakartaSans-OFL.txt') +
    '\n*/\n' +
    '@font-face { font-family: Jakarta; src: url(data:font/ttf;base64,' +
    font.toString('base64') +
    ') format("truetype"); font-weight: 200 800; font-display: swap; }\n';
  const policy =
    "default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; font-src data:; script-src 'sha256-" +
    hash +
    "'";
  return [
    marker,
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="' + policy + '">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>Consumption Scanner · Local review</title>',
    '<meta name="dsconsume-report-key" content="' + key + '">',
    '<style>' + fontStyle + asset('review.css') + '</style></head><body>',
    asset('body.html'),
    '<script type="application/json" id="scan">' + json + '</script>',
    '<script>' + script + '</script></body></html>',
    '',
  ].join('\n');
}
