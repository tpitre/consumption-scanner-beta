// Adapted from southleft/ds-audit's TokenMatcher (MIT).
import Color, { type ColorInstance } from 'color';
import type { Category, Token } from './types.js';

export type Catalog = {
  tokens: Map<string, Token>;
  declaredNames: ReadonlySet<string>;
  candidates(value: string, category: Category): Token[];
  exact(value: string, category: Category): Token | undefined;
  near(value: string): { token: Token; deltaE: number } | undefined;
};

type Candidate = { token: Token; type?: string; aliasOf?: string };
type Swatch = { token: Token; alpha: number; lab: number[] };

function parseColor(value: string): ColorInstance | undefined {
  const text = value.trim().toLowerCase();
  if (!/^(?:#[a-f\d]{3,8}|(?:rgba?|hsla?|hwb)\(.+\)|[a-z]{3,25})$/.test(text)) return;
  try {
    return Color(text);
  } catch {
    return;
  }
}

function key(value: string, color?: ColorInstance) {
  if (color) return 'color:' + color.hex() + '/' + color.alpha();
  const text = value.trim().replace(/\s+/g, ' ');
  const dimension = /^([+-]?(?:\d*\.)?\d+)([a-z%]*)$/i.exec(text);
  if (dimension) return 'number:' + Number(dimension[1]) + dimension[2]!.toLowerCase();
  return 'literal:' + text;
}

// "dimension" alone doesn't distinguish a radius from a gap. Use the token
// type and path before accepting a match that only shares a numerical value.
function categoryByName(name: string): Category | undefined {
  const words = name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z]+/);
  if (words.includes('radius') || words.includes('radii')) return 'radius';
  if (words.some((word) => ['shadow', 'shadows', 'elevation'].includes(word))) return 'shadow';
  if (
    words.some(
      (word, index) =>
        ['font', 'type', 'typography', 'lineheight', 'letter', 'weight', 'text'].includes(word) ||
        (word === 'line' && words[index + 1] === 'height'),
    )
  )
    return 'typography';
  if (words.some((word) => ['z', 'zindex', 'layer'].includes(word))) return 'zIndex';
  if (
    words.some((word) =>
      ['space', 'spacing', 'margin', 'padding', 'gap', 'inset', 'gutter'].includes(word),
    )
  )
    return 'spacing';
  if (
    words.some((word) =>
      ['size', 'sizing', 'width', 'height', 'dimensions', 'border'].includes(word),
    )
  )
    return 'size';
  return;
}

function inferCategory(
  { token, type, aliasOf }: Candidate,
  color?: ColorInstance,
): Category | undefined {
  if (color) return 'color';
  if (/^-?[.\d]+m?s$/i.test(token.value)) return 'duration';
  return categoryByName(type ?? '') ?? categoryByName(token.name) ?? categoryByName(aliasOf ?? '');
}

function rank(entry: Candidate) {
  if (entry.token.primitive) return 2;
  return entry.aliasOf || /\bsemantic\b/i.test(entry.token.name) ? 0 : 1;
}

export function indexTokens(
  tokens: Map<string, Token>,
  candidates: Candidate[],
  declaredNames: ReadonlySet<string>,
): Catalog {
  const values = new Map<string, Map<Category | undefined, Token[]>>();
  const colors: Swatch[] = [];
  for (const item of candidates.sort((a, b) => rank(a) - rank(b))) {
    const token = item.token;
    const color = parseColor(token.value);
    const category = inferCategory(item, color);
    const value = key(token.value, color);
    const byCategory = values.get(value) ?? new Map<Category | undefined, Token[]>();
    const existing = byCategory.get(category);
    if (existing) {
      existing.push(token);
      continue;
    }
    byCategory.set(category, [token]);
    values.set(value, byCategory);
    if (color) colors.push({ token, alpha: color.alpha(), lab: color.lab().array() });
  }

  function lookup(value: string, category: Category) {
    const matches = values.get(key(value, parseColor(value)));
    return matches?.get(category) ?? matches?.get(undefined) ?? [];
  }
  return {
    tokens,
    declaredNames,
    candidates: lookup,
    exact(value, category) {
      return lookup(value, category)[0];
    },
    near(value) {
      const color = parseColor(value);
      if (!color || values.has(key(value, color))) return;
      const target = color.lab().array();
      let best: ReturnType<Catalog['near']>;
      for (const { token, alpha, lab } of colors) {
        if (alpha !== color.alpha()) continue;
        const deltaE = Math.hypot(target[0]! - lab[0]!, target[1]! - lab[1]!, target[2]! - lab[2]!);
        if (deltaE <= 5 && (!best || deltaE < best.deltaE)) best = { token, deltaE };
      }
      return best;
    },
  };
}
