// Property checks adapted from southleft/ds-audit's TokenCoverageAuditor (MIT).
// Parse values inside actual declarations so strings, comments and URL fragments
// elsewhere in the source cannot contribute points.
import Color from 'color';
import parse from 'postcss-value-parser';
import type { Category, StyleValue } from './types.js';

export type Part = {
  category: Category;
  value: string;
  offset: number;
  literal?: string;
  reference?: string;
};

const dimension =
  /^([+-]?(?:\d*\.)?\d+)(px|r?(?:em|ch|ex|cap|ic|lh)|(?:[dls]?v|cq)(?:[whib]|min|max)|pt|cm|mm|in|pc|q|%|m?s)$/i;
const cssNumber = /^[+-]?(?:\d*\.)?\d+$/;
export function isDimensionUnit(suffix: string) {
  return dimension.exec('1' + suffix)?.[2] === suffix;
}
export const colorFunction = /^(?:rgba?|hsla?|hwb|(?:ok)?l(?:ab|ch))$/i;
const border = /^(?:border|outline|webkittextstroke)(?!.*radius)/;
const hairline =
  /^(?:border(?:top|right|bottom|left|(?:block|inline)(?:start|end)?)?|outline|webkittextstroke)(?:width)?$/;
const sxSpace = /^(?:[pm][xytrbl]?|(?:padding|margin)[xy]?|(?:column|row)?gap)$/;

function propertyKey(property: string) {
  return property.replaceAll('-', '').toLowerCase();
}

export function isTokenProperty(property: string) {
  return !/\s/.test(property) && categoryFor(propertyKey(property)) !== undefined;
}

function categoryFor(key: string): Category | undefined {
  if (/shadow$/.test(key)) return 'shadow';
  if (/radius$/.test(key)) return 'radius';
  if (key === 'zindex') return 'zIndex';
  if (/^(?:transition|animation)(?:duration|delay)?$/.test(key)) return 'duration';
  if (
    /^(?:font(?:size|weight|family)?|letterspacing|wordspacing|lineheight|textindent|typography)$/.test(
      key,
    )
  )
    return 'typography';
  if (
    /^(?:[pm][xytrbl]?|(?:scroll)?(?:padding|margin)[a-z]*|(?:row|column)?gap|inset[a-z]*|top|left|right|bottom|borderSpacing)$/i.test(
      key,
    )
  )
    return 'spacing';
  if (
    /color$|^(?:background|backgroundimage|bgcolor|fill|stroke|caret|accent|textdecoration)$/.test(
      key,
    )
  )
    return 'color';
  if (
    /^(?:(?:min|max)?(?:width|height|inlinesize|blocksize)|flex$|flexbasis|webkittextstroke|strokewidth|outline|border|gridtemplate|gridauto|backgroundsize|objectposition)/.test(
      key,
    )
  )
    return 'size';
}

// Decode CSS identifier escapes consistently in definitions and references.
// Re-escape punctuation so var(<name>) remains valid in a suggested replacement.
export function customPropertyName(raw: string): string | undefined {
  if (!raw.startsWith('--')) return;
  const name = raw.replace(
    /\\(?:([\da-f]{1,6})(?:\r\n|[\t\n\r\f ])?|([^\r\n\f]))/gi,
    (_, hex, escaped) => {
      const code = hex && Number.parseInt(hex, 16);
      if (hex && (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff))) return '\ufffd';
      const char = hex ? String.fromCodePoint(code) : escaped;
      return /[\w\-\u0080-\uffff]/.test(char) ? char : '\\' + char;
    },
  );
  return /^--(?:[\w\-\u0080-\uffff]|\\[^\r\n\f])+$/.test(name) ? name : undefined;
}

// A name can span multiple parser nodes when a hex escape ends in a space.
// The first comma starts the fallback, which never contributes a second usage.
export function variableName(node: parse.FunctionNode) {
  if (node.unclosed || node.value.toLowerCase() !== 'var') return;
  const comma = node.nodes.findIndex((child) => child.type === 'div' && child.value === ',');
  const primary = comma < 0 ? node.nodes : node.nodes.slice(0, comma);
  const raw = parse.stringify(primary, (child) => (child.type === 'comment' ? ' ' : undefined));
  return customPropertyName(raw.trim());
}

// Only these functions have independently scorable operands. Anonymous
// function nodes represent grouped arithmetic inside calc().
export function hasOperands(name: string) {
  return (
    name === '' ||
    /^(?:calc|clamp|min|max|repeat|(?:repeating-)?(?:linear|radial|conic)-gradient|color-mix)$/i.test(
      name,
    )
  );
}

function isColor(text: string) {
  if (!/^(?:#[\da-f]{3,8}|[a-z]{3,25})$/i.test(text)) return false;
  try {
    Color(text.toLowerCase());
    return true;
  } catch {
    return false;
  }
}

// Only admit two complete colors. Walking arbitrary function arguments would
// also credit incomplete pairs and unrelated values in other CSS properties.
function colorPair(nodes: parse.Node[], allowMix: boolean): boolean {
  const [light, separator, dark, extra] = nodes;
  if (!light || !dark || extra || separator?.type !== 'div' || separator.value !== ',')
    return false;
  return [light, dark].every((node) => {
    if (node.type === 'word') return isColor(node.value);
    if (node.type !== 'function' || node.unclosed) return false;
    if (variableName(node)) return true;
    if (allowMix && /^color-mix$/i.test(node.value)) {
      const [start, space, mode, comma, ...colors] = node.nodes;
      return (
        start?.type === 'word' &&
        start.value.toLowerCase() === 'in' &&
        space?.type === 'space' &&
        mode?.type === 'word' &&
        mode.value.toLowerCase() === 'srgb' &&
        comma?.type === 'div' &&
        comma.value === ',' &&
        colorPair(colors, false)
      );
    }
    // A small static subset. Leave newer color spaces, math and substitutions out.
    return /^(?:rgb\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\)|hsl\(\s*\d+\s*,\s*\d+%\s*,\s*\d+%\s*\))$/i.test(
      parse.stringify(node),
    );
  });
}

// MUI System 9.6 defaultSxConfig uses the palette on these exact JS keys.
// The broader CSS color category also includes pass-throughs like fill.
const paletteKeys = new Set([
  'color',
  'bgcolor',
  'backgroundColor',
  'outlineColor',
  'borderColor',
  'borderTopColor',
  'borderRightColor',
  'borderBottomColor',
  'borderLeftColor',
]);
export function paletteName(property: string, value: string, declared?: ReadonlySet<string>) {
  if (!paletteKeys.has(property) || !/^[\w-]+(?:\.[\w-]+)*$/.test(value)) return;
  if (/^(?:auto|inherit|currentcolor|initial|unset|revert|revert-layer)$/i.test(value)) return;
  // System's paletteTransform explicitly preserves this CSS keyword.
  if (value === 'grey' && ['color', 'bgcolor', 'backgroundColor'].includes(property)) return;
  const name = 'palette.' + value;
  // Keep existing diagnostics for unknown dotted paths. A bare word could
  // just be CSS. Only a matching declaration justifies a palette lookup.
  if (value.includes('.') || declared?.has(name)) return name;
}

export function parts(style: StyleValue, allowlist: Set<string>, mui: boolean): Part[] {
  const { value, offset, context, kind } = style;
  const key = propertyKey(style.property);
  const category = categoryFor(key);
  if (!category || allowlist.has(value)) return [];
  const result: Part[] = [];
  function reference(name: string, raw = value, at = 0) {
    if (!allowlist.has(raw) && !allowlist.has(name)) {
      result.push({
        category:
          /^palette\./.test(name) ||
          (border.test(key) &&
            /\b(?:solid|dotted|dashed|double)\b/.test(value) &&
            /\d(?:px|rem|em)\b/.test(value))
            ? 'color'
            : category!,
        offset: offset + at,
        value: raw,
        reference: name,
      });
    }
  }
  function literal(text: string, raw: string, at: number, type: Category) {
    const dim = dimension.exec(text);
    if (allowlist.has(text) || allowlist.has(raw) || (dim && Number(dim[1]) === 0)) return;
    if (
      (dim && dim[2] === '%' && Number(dim[1]) === 100) ||
      (hairline.test(key) && /^1(?:\.0+)?px$/i.test(text))
    )
      return;
    result.push({ category: type, value: raw, offset: offset + at, literal: text });
  }
  if (kind === 'reference') {
    // Only calls have argument offsets. A property key can look just like a call.
    const offsets = style.argumentOffsets;
    if (!offsets) {
      reference(value.replace(/^(?:theme|tokens|designSystem|ds)\./, ''));
    } else if (mui && offsets.length === 0) {
      reference('spacing.1');
    } else {
      // Keep the positions of numeric factors around a literal "auto".
      const factors = value.slice('theme.spacing('.length, -1).split(',');
      for (const [index, at] of offsets.entries()) {
        const factor = Number(factors[index]);
        if (Number.isFinite(factor) && factor !== 0)
          reference('spacing.' + Math.abs(factor), value, at - offset);
      }
    }
    return result;
  }
  if (kind === 'number') {
    const n = Number(value);
    if (!n || key === 'flex') return result;
    // Short sx keys are theme scales. With no known scale, a number has no safe pixel interpretation.
    if (!mui && context === 'sx' && /^[pm][xytrbl]?$/.test(key)) return result;
    if (mui && context === 'sx') {
      if (sxSpace.test(key) || /^(?:margin|padding)/.test(key)) reference('spacing.' + Math.abs(n));
      else if (category === 'radius') reference('shape.borderRadius');
      else if (category === 'shadow') reference('shadows.' + n);
      else if (/^(?:min|max)?(?:width|height)$/.test(key) && n > 0 && n <= 1) {
        // Shift the decimal point directly. Binary multiplication can turn
        // 0.55 into 55.00000000000001%, missing an exact 55% token.
        const [coefficient, exponent = '0'] = String(n).split('e');
        const percent = Number(coefficient + 'e' + (Number(exponent) + 2));
        literal(percent + '%', value, 0, category);
      } else return numeric();
      return result;
    }
    return numeric();
  }
  function numeric() {
    if (key === 'zindex' || key === 'fontweight' || key === 'lineheight')
      literal(value, value, 0, category!);
    else if (category !== 'color' && category !== 'duration' && category !== 'shadow')
      literal(value + 'px', value, 0, category!);
    return result;
  }
  if (style.implicitPalette) {
    reference(style.implicitPalette);
    return result;
  }

  const root = parse(value).nodes;
  // Only the outer slash separates font size from line height. A division
  // in calc() or a slash in a family name does not introduce another value.
  const slash = key === 'font' ? root.findIndex((n) => n.type === 'div' && n.value === '/') : -1;
  const lineHeight =
    slash < 0
      ? undefined
      : root.slice(slash + 1).find((n) => n.type !== 'space' && n.type !== 'comment');
  function visit(nodes: parse.Node[]) {
    for (const node of nodes) {
      const at = node.sourceIndex;
      const text = node.value;
      if (node.type === 'function') {
        const raw = value.slice(at, node.sourceEndIndex);
        if (node.unclosed) continue;
        if (text.toLowerCase() === 'var') {
          const name = variableName(node);
          if (name) reference(name, raw, at);
        } else if (colorFunction.test(text)) {
          if (/(?:var\(|\$)/i.test(raw)) visit(node.nodes);
          else if (/\d/.test(raw)) literal(raw, raw, at, 'color');
        } else if (
          hasOperands(text) ||
          (context === 'css' &&
            /^(?:color|background|background-color|border-color|outline-color|text-decoration-color|caret-color|fill|stroke)$/i.test(
              style.property,
            ) &&
            nodes === root &&
            nodes.length === 1 &&
            text.toLowerCase() === 'light-dark' &&
            colorPair(node.nodes, true))
        ) {
          visit(node.nodes);
        }
        // Ignore fallbacks inside var(), URL contents, and unknown functions.
        continue;
      }
      if (node.type !== 'word') continue;
      const interpolation = context === 'scss' && /^#\{(\$[\w-]+)\}$/.exec(text)?.[1];
      if (interpolation) {
        reference(interpolation, interpolation, at + 2);
        continue;
      }
      if (/^\$[\w-]+$/.test(text)) {
        reference(text, text, at);
        continue;
      }
      const dim = dimension.exec(text);
      if (dim && category !== 'color' && category !== 'zIndex') {
        if ((category === 'duration') === /^(?:s|ms)$/i.test(dim[2]!))
          literal(text, text, at, category!);
      } else if (
        (key === 'fontweight' ||
          key === 'zindex' ||
          key === 'lineheight' ||
          (key === 'font' && Number(text) >= 100) ||
          (node === lineHeight && Number(text) > 0)) &&
        cssNumber.test(text) &&
        Number(text) !== 0
      ) {
        literal(text, text, at, category!);
      } else if (
        (category === 'color' || border.test(key) || category === 'shadow') &&
        isColor(text)
      ) {
        literal(text, text, at, 'color');
      }
    }
  }
  visit(root);
  // A fully literal shadow counts as one decision. A variable, expression
  // or a shadow containing only zeroes must not become a composite literal.
  if (category === 'shadow' && style.interpolated) return result.filter((part) => part.reference);
  if (category === 'shadow' && result.length && !/(?:var|calc|min|max|clamp)\(|\$/i.test(value)) {
    result.length = 0;
    literal(value, value, 0, 'shadow');
  }
  return result;
}
