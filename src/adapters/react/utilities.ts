import ts from 'typescript';
import type { TokenOptions } from '../../core/manifest.js';
import type { StyleValue } from '../../tokens/types.js';

const properties = new Map(
  Object.entries({
    bg: 'background-color',
    fill: 'fill',
    stroke: 'stroke',
    accent: 'accent-color',
    caret: 'caret-color',
    w: 'width',
    h: 'height',
    'min-w': 'min-width',
    'min-h': 'min-height',
    'max-w': 'max-width',
    'max-h': 'max-height',
    gap: 'gap',
    'gap-x': 'column-gap',
    'gap-y': 'row-gap',
    top: 'top',
    bottom: 'bottom',
    left: 'left',
    right: 'right',
    inset: 'inset',
    'inset-x': 'inset-inline',
    'inset-y': 'inset-block',
    rounded: 'border-radius',
    font: 'font-weight',
    leading: 'line-height',
    tracking: 'letter-spacing',
    shadow: 'box-shadow',
    z: 'z-index',
    duration: 'transition-duration',
    delay: 'transition-delay',
  }),
);
for (const base of ['padding', 'margin']) {
  for (const [axis, suffix] of Object.entries({
    '': '',
    x: '-inline',
    y: '-block',
    t: '-top',
    b: '-bottom',
    r: '-right',
    l: '-left',
    s: '-inline-start',
    e: '-inline-end',
  }))
    properties.set(base[0] + axis, base + suffix);
}

function utilityProperty(name: string, value: string) {
  // A size and a color can share a prefix. Tailwind also accepts explicit
  // length: and color: hints for variables whose type is otherwise ambiguous.
  const size = /^(?:length:|[+-]?[\d.]|calc\(|clamp\()/i.test(value);
  if (name === 'text') return size ? 'font-size' : 'color';
  if (name === 'border') return size ? 'border-width' : 'border-color';
  return properties.get(name);
}

/** Inspect complete static JSX class names without executing a Tailwind config. */
export function utilityStyles(
  source: ts.SourceFile,
  utilities: NonNullable<TokenOptions['utilities']>,
): StyleValue[] {
  const styles: StyleValue[] = [];
  function emit(full: string, offset: number) {
    const name = full.replace(/^(?:(?:[\w-]+|\[[^\]]+\]):)+/, '').replace(/^!|!$/g, '');
    const key = Object.hasOwn(utilities, full) ? full : name;
    if (Object.hasOwn(utilities, key)) {
      const { property, token } = utilities[key]!;
      styles.push({
        property,
        value: 'tokens.' + token,
        offset,
        kind: 'reference',
        context: 'className',
      });
      return;
    }
    const match = /^([a-z-]+)-\[([^\]]+)\]$/.exec(name);
    if (!match) return;
    const property = utilityProperty(match[1]!, match[2]!);
    if (!property) return;
    const raw = match[2]!.replace(/^(?:length|color):/, '');
    if (!raw) return;
    const value = raw.replace(/(?:var|url)\([^)]*\)|_/g, (part) => (part === '_' ? ' ' : part));
    const start = offset + full.lastIndexOf(']') - raw.length;
    styles.push({ property, value, offset: start, kind: 'css', context: 'className' });
  }

  // A fragment next to an interpolation may be only part of a class. Keep
  // whole whitespace-delimited utilities, reading raw source for exact offsets.
  function fragment(start: number, end: number, openLeft = false, openRight = false) {
    const text = source.text.slice(start, end);
    for (const match of text.matchAll(/\S+/g)) {
      if (openLeft && match.index === 0) continue;
      if (openRight && match.index + match[0].length === text.length) continue;
      emit(match[0], start + match.index);
    }
  }

  function inspect(expr: ts.Expression) {
    if (ts.isStringLiteralLike(expr)) {
      fragment(expr.getStart(source) + 1, expr.end - 1);
    } else if (ts.isTemplateExpression(expr)) {
      fragment(expr.head.getStart(source) + 1, expr.head.end - 2, false, true);
      let left = expr.head.end - 2;
      for (const span of expr.templateSpans) {
        const tail = span.literal.kind === ts.SyntaxKind.TemplateTail;
        const right = span.literal.getStart(source) + 1;
        const boundaryBefore =
          left === expr.getStart(source) + 1 || /\s/.test(source.text[left - 1]!);
        const boundaryAfter = right === expr.end - 1 || /\s/.test(source.text[right]!);
        if (boundaryBefore && boundaryAfter) inspect(span.expression);
        left = span.literal.end - (tail ? 1 : 2);
        fragment(right, left, true, !tail);
      }
    } else if (
      ts.isParenthesizedExpression(expr) ||
      ts.isAsExpression(expr) ||
      ts.isSatisfiesExpression(expr)
    ) {
      inspect(expr.expression);
    } else if (ts.isConditionalExpression(expr)) {
      inspect(expr.whenTrue);
      inspect(expr.whenFalse);
    } else if (ts.isBinaryExpression(expr)) {
      const op = expr.operatorToken.kind;
      if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
        inspect(expr.left);
        inspect(expr.right);
      } else if (op === ts.SyntaxKind.AmpersandAmpersandToken) inspect(expr.right);
    }
  }

  function visit(node: ts.Node) {
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && node.name.text === 'className') {
      const init = node.initializer;
      if (init && ts.isStringLiteral(init)) inspect(init);
      if (init && ts.isJsxExpression(init) && init.expression) inspect(init.expression);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return styles;
}
