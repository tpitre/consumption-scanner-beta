// Deterministic draw without replacement. Component-only mode preserves the v0 seed and order.
import { sampleIndices } from '../dist/core/draw.js';
import { readFileSync } from 'node:fs';
import { anyReportSchema } from '../dist/core/report.js';

const args = process.argv.slice(2);
const tokens = args[0] === '--tokens';
const [seed, ...paths] = tokens ? args.slice(1) : [args[1] ?? 'traccar-v0-01', args[0]];
if (!paths.length || !paths[0])
  throw new Error(
    'Usage: node scripts/sample.mjs report.json [seed] or node scripts/sample.mjs --tokens seed report.json [...]',
  );
const population = [];
for (const [source, file] of paths.entries()) {
  const report = anyReportSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  if (tokens && !report.tokens) throw new Error('Expected a token-enabled report for ' + file);
  const findings = tokens ? report.tokens.findings : report.findings;
  findings.forEach((finding, index) =>
    population.push({ ...(tokens ? { source } : {}), index, ...finding }),
  );
}
if (population.length < 50)
  throw new Error('Fewer than 50 findings. The acceptance sample requires 50 distinct findings.');
console.log(
  JSON.stringify(
    sampleIndices(population.length, seed).map((index) => population[index]),
    null,
    2,
  ),
);
