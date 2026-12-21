import { z } from 'zod';

const count = z.int().nonnegative();
const location = { file: z.string(), line: z.int().positive(), column: z.int().positive() };
const severity = z.enum(['low', 'medium', 'high']);
const evidence = {
  ...location,
  tag: z.string(),
  component: z.string(),
  snippet: z.string(),
  suggestion: z.string(),
};
const finding = z.discriminatedUnion('kind', [
  z.strictObject({ ...evidence, kind: z.literal('raw') }),
  z.strictObject({
    ...evidence,
    kind: z.literal('override'),
    severity,
    overrides: z.array(z.strictObject({ prop: z.string(), severity })).min(1),
  }),
]);
const rate = z.union([
  z.strictObject({ value: z.number().min(0).max(1), reason: z.null() }),
  z.strictObject({ value: z.null(), reason: z.string().min(1) }),
]);
const summary = z.strictObject({
  dsInstances: count,
  rawEquivalents: count,
  meaningfulOverrides: count,
  lowOnlyOverrides: count,
  adoption: rate,
  overrideRate: rate,
});
export const reportSchema = z.strictObject({
  schemaVersion: z.literal('1.0.0'),
  scoringVersion: z.literal('1.0.0'),
  scannerVersion: z.string(),
  manifest: z.strictObject({
    version: z.string(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    packages: z.array(z.string()),
  }),
  coverage: z.strictObject({
    eligibleFiles: count,
    parsedFiles: count,
    parseRate: rate,
    failures: z.array(z.strictObject({ ...location, message: z.string() })),
  }),
  totals: summary,
  directoryDepth: z.int().positive(),
  directories: z.array(z.strictObject({ directory: z.string(), ...summary.shape })),
  components: z.array(z.strictObject({ component: z.string(), ...summary.shape })),
  findings: z.array(finding),
});

export type Finding = z.infer<typeof finding>;
export type Rate = z.infer<typeof rate>;
export type Summary = z.infer<typeof summary>;

export type Coverage = Report['coverage'];

const category = z.enum([
  'color',
  'spacing',
  'size',
  'typography',
  'radius',
  'shadow',
  'duration',
  'zIndex',
]);
const tokenSummary = z.strictObject({
  tokenized: count,
  hardcoded: count,
  exact: count,
  near: count,
  unmatched: count,
  ghosts: count,
  primitives: count,
  unverified: count,
  tokenUsage: rate,
});
const styleSite = {
  ...location,
  snippet: z.string(),
  property: z.string(),
  value: z.string(),
  category,
  context: z.enum(['css', 'scss', 'styled', 'sx', 'style', 'cssProp', 'makeStyles', 'className']),
};
const tokenFinding = z.strictObject({
  ...styleSite,
  kind: z.enum(['exact', 'near', 'unmatched', 'ghost', 'primitive']),
  token: z.string().nullable(),
  tokenValue: z.string().nullable(),
  alternatives: z.array(z.string()),
  deltaE: z.number().nonnegative().nullable(),
  suggestion: z.string(),
});
const tokenReference = z.strictObject({
  ...styleSite,
  token: z.string(),
  verified: z.boolean(),
});
const tokenReport = z.strictObject({
  catalog: z
    .strictObject({ sha256: z.string().regex(/^[a-f0-9]{64}$/), entries: count })
    .nullable(),
  stylesheets: reportSchema.shape.coverage,
  totals: tokenSummary,
  categories: z.array(z.strictObject({ category, ...tokenSummary.shape })),
  directories: z.array(z.strictObject({ directory: z.string(), ...tokenSummary.shape })),
  findings: z.array(tokenFinding),
  references: z.array(tokenReference),
});

export const reportV2Schema = reportSchema.extend({
  schemaVersion: z.literal('2.0.0'),
  scoringVersion: z.literal('2.0.0'),
  tokens: tokenReport,
});
export const anyReportSchema = z.discriminatedUnion('schemaVersion', [
  reportSchema,
  reportV2Schema,
]);
export type Report = z.infer<typeof anyReportSchema>;
export type TokenReport = z.infer<typeof tokenReport>;
export type TokenFinding = z.infer<typeof tokenFinding>;
export type TokenReference = z.infer<typeof tokenReference>;
export type TokenSummary = z.infer<typeof tokenSummary>;
