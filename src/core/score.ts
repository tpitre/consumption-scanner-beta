import type { Rate, Summary } from './report.js';

export type Counts = Pick<
  Summary,
  'dsInstances' | 'rawEquivalents' | 'meaningfulOverrides' | 'lowOnlyOverrides'
>;
export const emptyCounts = (): Counts => ({
  dsInstances: 0,
  rawEquivalents: 0,
  meaningfulOverrides: 0,
  lowOnlyOverrides: 0,
});

export function rate(numerator: number, denominator: number, reason: string): Rate {
  return denominator === 0
    ? { value: null, reason }
    : { value: numerator / denominator, reason: null };
}

export function score(counts: Counts): Summary {
  const { dsInstances, rawEquivalents, meaningfulOverrides } = counts;
  return {
    ...counts,
    adoption: rate(dsInstances, dsInstances + rawEquivalents, 'No DS instances or raw equivalents'),
    overrideRate: rate(dsInstances - meaningfulOverrides, dsInstances, 'No DS instances'),
  };
}
