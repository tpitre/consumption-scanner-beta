import { createHash } from 'node:crypto';

/** Reproducible random order, independent of priority and display filters. */
export function sampleIndices(size: number, seed: string) {
  return Array.from({ length: size }, (_, index) => ({
    key: createHash('sha256')
      .update(seed + ':' + index)
      .digest('hex'),
    index,
  }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .slice(0, 50)
    .map((item) => item.index);
}
