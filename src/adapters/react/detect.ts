import ts from 'typescript';
import { quotedValue } from './quoted-value.js';
import { localStyle, styleReturns } from './style-object.js';
import { unchangedArray, unchangedScalar } from './array-reads.js';
import { onlyJsxReads, propertyKey, unwrap } from './identity.js';
import { styleEvidence, type Declaration } from './style-evidence.js';
import type { Manifest } from '../../core/manifest.js';
import { parseReplacement, selectorValue, type Replacement } from '../../core/replacement.js';

const buttonStateAttributes = [
  'aria-current',
  'aria-pressed',
  'aria-expanded',
  'aria-haspopup',
  'aria-controls',
  'aria-selected',
  'aria-checked',
] as const;
export type ButtonStateAttribute = (typeof buttonStateAttributes)[number];

type Override = { prop: string; severity: 'low' | 'medium' | 'high' };
export type Observation = {
  kind: 'ds' | 'raw';
  component: string;
  line: number;
  column: number;
  snippet: string;
  tag: string;
  overrides: Override[];
  role?: string;
  uncertainRole?: boolean;
  numericInput?: boolean;
  buttonParent?: string;
  writtenButtonForm?: 'form' | 'formAndRef';
  nativeLabelParent?: boolean;
  writtenDefaultChecked?: boolean;
  asChild?: { child?: string; uncertain: boolean };
  inlineSpreadProps?: string[];
  composedBy?: string;
  newTab?: boolean;
  styledButton?: boolean;
  buttonStates?: ButtonStateAttribute[];
  styleOrigins?: { prop: string; line: number }[];
  declarations?: Declaration[];
};

type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
type Rule = Replacement & { component: string };

function attributeValue(attr: ts.JsxAttribute) {
  const value = attr.initializer;
  return value && ts.isJsxExpression(value) ? value.expression : value;
}

function attributeName({ name }: ts.JsxAttribute) {
  return ts.isIdentifier(name) ? name.text : name.namespace.text + ':' + name.name.text;
}

// A spread can overwrite an earlier discriminating attribute. A later explicit
// attribute restores certainty. Do not assume that a dynamic input is a checkbox.
// Undefined means absent. Null means the value may have changed at runtime.
function literalAttribute(node: Opening, key: string): string | null | undefined {
  let result: string | null | undefined;
  for (const attr of node.attributes.properties) {
    if (ts.isJsxSpreadAttribute(attr)) {
      const spread = unwrap(attr.expression);
      if (
        !ts.isObjectLiteralExpression(spread) ||
        spread.properties.some(
          (entry) =>
            ts.isSpreadAssignment(entry) ||
            ts.isComputedPropertyName(entry.name) ||
            entry.name.text === key,
        )
      )
        result = null;
    } else if (attributeName(attr) === key) {
      const value = attributeValue(attr);
      const expr = value && unwrap(value);
      if (!expr || expr.kind === ts.SyntaxKind.TrueKeyword) result = 'true';
      else if (attr.initializer && ts.isStringLiteral(attr.initializer))
        result = quotedValue(attr.initializer.text) ?? null;
      else if (ts.isStringLiteralLike(expr) || ts.isNumericLiteral(expr)) result = expr.text;
      else if (
        ts.isPrefixUnaryExpression(expr) &&
        (expr.operator === ts.SyntaxKind.MinusToken || expr.operator === ts.SyntaxKind.PlusToken)
      ) {
        // TypeScript stores the sign separately. Stringify the value so -0 matches 0.
        const operand = unwrap(expr.operand);
        const sign = expr.operator === ts.SyntaxKind.MinusToken ? -1 : 1;
        result = ts.isNumericLiteral(operand) ? String(sign * Number(operand.text)) : null;
      } else if (expr.kind === ts.SyntaxKind.FalseKeyword) result = 'false';
      else result = null;
    }
  }
  return result;
}

function writtenAsChild(node: Opening): boolean {
  const attr = node.attributes.properties
    .filter(ts.isJsxAttribute)
    .filter((entry) => attributeName(entry) === 'asChild')
    .at(-1);
  if (!attr) return false;
  const value = attr.initializer;
  return (
    !value ||
    (ts.isJsxExpression(value) &&
      !!value.expression &&
      unwrap(value.expression).kind === ts.SyntaxKind.TrueKeyword)
  );
}

function singleWrittenChild(node: Opening): Opening | undefined {
  if (!ts.isJsxOpeningElement(node)) return;
  const children = node.parent.children.filter(
    (child) =>
      !(ts.isJsxText(child) && !child.text.trim()) &&
      !(ts.isJsxExpression(child) && !child.expression),
  );
  if (children.length !== 1) return;
  const child = children[0]!;
  if (ts.isJsxElement(child)) return child.openingElement;
  if (ts.isJsxSelfClosingElement(child)) return child;
}

export function asChildExample(file: string, site: Observation): string | undefined {
  if (!site.asChild) return;
  const { child, uncertain } = site.asChild;
  return (
    file +
    ':' +
    site.line +
    ':' +
    site.column +
    ' <' +
    site.tag +
    '>' +
    (child ? ' direct child <' + child + '>' : ' (no single written JSX child)') +
    (uncertain ? ' (later spread may change asChild)' : '')
  );
}

export function asChildSummary(count: number): string {
  return (
    count +
    (count === 1 ? ' mapped JSX site has' : ' mapped JSX sites have') +
    ' a written true asChild prop. Multiple written JSX sites can compose one rendered element. Check the actual composition contract.'
  );
}

// This is a written-key hint, separate from override detection. An unknown spread
// can change the value. A later direct JSX prop supersedes the same spread key.
function inlineSpreadProps(node: Opening, props: Set<string>) {
  let keys: Set<string> | undefined;
  for (const attr of node.attributes.properties) {
    if (ts.isJsxAttribute(attr)) {
      keys?.delete(attributeName(attr));
      continue;
    }
    const object = unwrap(attr.expression);
    if (!ts.isObjectLiteralExpression(object)) continue;
    for (const entry of object.properties) {
      if (!ts.isPropertyAssignment(entry) && !ts.isShorthandPropertyAssignment(entry)) continue;
      const key = propertyKey(entry.name);
      if (!key || !props.has(key)) continue;
      // A literal __proto__ setter contributes no own property to the spread.
      if (
        key === '__proto__' &&
        ts.isPropertyAssignment(entry) &&
        !ts.isComputedPropertyName(entry.name)
      )
        continue;
      (keys ??= new Set()).add(key);
    }
  }
  return keys?.size ? [...keys] : undefined;
}

export function spreadExample(file: string, site: Observation) {
  const { inlineSpreadProps, line, column, tag } = site;
  if (!inlineSpreadProps) return;
  return `${file}:${line}:${column} <${tag}> ${inlineSpreadProps.join(', ')}`;
}

export function spreadSummary(count: number) {
  return (
    count +
    (count === 1
      ? ' mapped JSX site names a configured style prop in an inline spread.'
      : ' mapped JSX sites name configured style props in inline spreads.') +
    ' The override score checks direct props only. Check prop order before treating a style as removed.'
  );
}

function matches(node: Opening, rule: Rule): boolean | undefined {
  let uncertain = false;
  for (const [key, expected] of rule.attributes) {
    const actual = literalAttribute(node, key);
    if (actual === null) uncertain = true;
    else if (actual === undefined || selectorValue(rule.tag, key, actual) !== expected)
      return false;
  }
  return uncertain ? undefined : true;
}

function rawEquivalent(node: Opening, rules: Rule[]) {
  const possible: Rule[] = [];
  let best: Rule | undefined;
  for (const rule of rules) {
    const match = matches(node, rule);
    if (match === false) continue;
    possible.push(rule);
    if (match && (!best || rule.attributes.size > best.attributes.size)) best = rule;
  }
  // Tied or potentially more specific rules for different components are ambiguous.
  if (!best) return possible.length ? null : undefined;
  const { component, attributes } = best;
  if (
    possible.some((rule) => rule.component !== component && rule.attributes.size >= attributes.size)
  ) {
    return null;
  }
  return best;
}

function empty(value: ts.Expression, checker?: ts.TypeChecker): boolean {
  const expr = unwrap(value);
  if (ts.isIdentifier(expr) && expr.text === 'undefined') {
    if (!checker) return true;
    const symbol = checker.getSymbolAtLocation(expr);
    return !!symbol && checker.isUndefinedSymbol(symbol);
  }
  return (
    expr.kind === ts.SyntaxKind.FalseKeyword ||
    expr.kind === ts.SyntaxKind.NullKeyword ||
    ts.isVoidExpression(expr) ||
    (ts.isStringLiteralLike(expr) && !expr.text.trim()) ||
    (ts.isObjectLiteralExpression(expr) && !expr.properties.length) ||
    (ts.isArrayLiteralExpression(expr) && expr.elements.every((item) => empty(item, checker)))
  );
}

// Only inspect recognizable literal evidence inside listed props. No token lookup,
// interpretation of utility classes, or evaluation of the application's functions.
const cssLiteral =
  /(?:^|[\s(:,])(?:#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})(?![\w-])|(?:rgba?|hsla?|hwb|(?:ok)?l(?:ab|ch))\(\s*[\d.+-]|[+-]?(?:\d*\.)?\d+(?:px|r?em|vh|vw|vmin|vmax|ch|ex|pt|cm|mm|in|%)(?![\w-]))/i;
const namedColors = new Set(
  `aliceblue antiquewhite aqua aquamarine azure beige bisque black
  blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral
  cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen
  darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon
  darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink
  deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro
  ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo
  ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan
  lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen
  lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen
  magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen
  mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream
  mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid
  palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum
  powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown
  seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen
  steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen`.split(
    /\s+/,
  ),
);
const dimension =
  /^(?:(?:min|max)?(?:width|height)|fontSize|letterSpacing|border(?:[a-z]*)(?:Width|Radius)|(?:margin|padding|gap|inset)[a-z]*|top|right|bottom|left)$/i;

function literalText(text: string) {
  if (cssLiteral.test(text)) return true;
  return text.split(';').some((declaration) => {
    const color = /^(?:[\w-]+\s*:\s*)?([a-z]+)(?:\s*!important)?$/i.exec(declaration.trim())?.[1];
    return color && namedColors.has(color.toLowerCase());
  });
}

// Reject obvious dead fallbacks without evaluating user code. A false,
// zero or empty string reaches the right side of || but not of ??.
function mayFallBack(value: ts.Expression, nullish: boolean): boolean {
  const expr = unwrap(value);
  if (ts.isConditionalExpression(expr))
    return mayFallBack(expr.whenTrue, nullish) || mayFallBack(expr.whenFalse, nullish);
  if (ts.isNumericLiteral(expr)) return !nullish && Number(expr.text) === 0;
  if (ts.isStringLiteralLike(expr)) return !nullish && expr.text === '';
  // Untagged interpolation produces a string. Only empty cooked chunks
  // leave room for an empty result, even if a substitution is unknown.
  if (ts.isTemplateExpression(expr))
    return (
      !nullish && expr.head.text === '' && expr.templateSpans.every((s) => s.literal.text === '')
    );
  if (expr.kind === ts.SyntaxKind.FalseKeyword) return !nullish;
  if (ts.isTypeOfExpression(expr)) return false;
  if (ts.isPrefixUnaryExpression(expr)) {
    if (expr.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(expr.operand))
      return !nullish && Number(expr.operand.text) === 0;
    return !nullish;
  }
  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (op === ts.SyntaxKind.BarBarToken)
      return mayFallBack(expr.left, false) && mayFallBack(expr.right, nullish);
    if (op === ts.SyntaxKind.QuestionQuestionToken) {
      // In (a ?? b) || c, a falsy but non-nullish a can reach c regardless of b.
      if (!nullish) return mayFallBack(expr.left, false);
      return mayFallBack(expr.left, true) && mayFallBack(expr.right, true);
    }
    // Relational, equality, arithmetic, shift and bitwise results are never nullish.
    if (
      (op >= ts.SyntaxKind.LessThanToken && op <= ts.SyntaxKind.CaretToken) ||
      op === ts.SyntaxKind.InKeyword ||
      op === ts.SyntaxKind.InstanceOfKeyword
    )
      return !nullish;
  }
  return !(
    expr.kind === ts.SyntaxKind.TrueKeyword ||
    ts.isObjectLiteralExpression(expr) ||
    ts.isArrayLiteralExpression(expr) ||
    ts.isArrowFunction(expr) ||
    ts.isFunctionExpression(expr) ||
    ts.isNewExpression(expr)
  );
}

function hasLiteral(value: ts.Expression, prop: string, key = ''): boolean {
  const expr = unwrap(value);
  if (ts.isStringLiteralLike(expr)) return literalText(expr.text);
  if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.MinusToken) {
    return hasLiteral(expr.operand, prop, key);
  }
  if (ts.isNumericLiteral(expr) && Number(expr.text) !== 0 && dimension.test(key)) {
    // sx uses theme units for spacing/radii and fractions for widths/heights.
    if (
      prop === 'sx' &&
      (/^(margin|padding|gap|border.*radius)/i.test(key) ||
        (/(width|height)$/i.test(key) && Number(expr.text) <= 1))
    ) {
      return false;
    }
    return true;
  }
  if (ts.isObjectLiteralExpression(expr)) {
    return expr.properties.some(
      (p) =>
        ts.isPropertyAssignment(p) &&
        hasLiteral(p.initializer, prop, ts.isComputedPropertyName(p.name) ? '' : p.name.text),
    );
  }
  if (ts.isArrayLiteralExpression(expr)) {
    return expr.elements.some((item) => hasLiteral(item, prop, key));
  }
  if (ts.isConditionalExpression(expr)) {
    return hasLiteral(expr.whenTrue, prop, key) || hasLiteral(expr.whenFalse, prop, key);
  }
  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return hasLiteral(expr.right, prop, key);
    if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
      return (
        hasLiteral(expr.left, prop, key) ||
        (mayFallBack(expr.left, op === ts.SyntaxKind.QuestionQuestionToken) &&
          hasLiteral(expr.right, prop, key))
      );
    }
  }
  if (
    (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) &&
    !expr.asteriskToken &&
    !expr.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
  )
    return styleReturns(expr).some((result) => hasLiteral(result, prop, key));
  if (ts.isTaggedTemplateExpression(expr)) return hasLiteral(expr.template, prop, key);
  if (ts.isTemplateExpression(expr)) {
    return (
      literalText(expr.head.text) || expr.templateSpans.some((s) => literalText(s.literal.text))
    );
  }
  return false;
}

function findOverrides(node: Opening, props: Set<string>, checker?: ts.TypeChecker) {
  const styleOrigins: { prop: string; line: number }[] = [];
  const overrides: Override[] = [];
  const declarations: Declaration[] = [];
  for (const attr of node.attributes.properties) {
    if (!ts.isJsxAttribute(attr)) continue;
    const prop = attributeName(attr);
    if (!props.has(prop)) continue;
    const value = attributeValue(attr);
    const quoted =
      attr.initializer && ts.isStringLiteral(attr.initializer)
        ? quotedValue(attr.initializer.text)
        : undefined;
    if (quoted !== undefined ? !quoted.trim() : value && empty(value, checker)) continue;
    const local =
      checker && value && prop !== 'className'
        ? localStyle(value, checker, (leaf) => empty(leaf, checker))
        : undefined;
    if (local && checker && empty(local.value, checker)) {
      if (ts.isArrayLiteralExpression(local.value)) {
        if (unchangedArray(local.binding, local.path, local.value, checker)) continue;
      } else if (ts.isObjectLiteralExpression(local.value)) {
        if (onlyJsxReads(local.binding, checker)) continue;
      } else if (unchangedScalar(local.binding, local.path, checker)) continue;
    }
    const init = local?.value;
    const literal =
      quoted !== undefined ? literalText(quoted) : value && hasLiteral(init ?? value, prop);
    const severity = prop === 'className' ? 'low' : literal ? 'high' : 'medium';
    if (init && severity === 'high')
      styleOrigins.push({
        prop,
        line: init.getSourceFile().getLineAndCharacterOfPosition(init.getStart()).line + 1,
      });
    overrides.push({ prop, severity });
    if (value && checker) declarations.push(...styleEvidence(prop, value, checker));
  }
  return { overrides, styleOrigins, declarations };
}

function snippet(node: Opening, source: ts.SourceFile, focus?: string) {
  const limit = 240;
  let text = node.getText(source).replace(/\s+/g, ' ');
  if (text.length > limit && focus) {
    const attr = node.attributes.properties.find(
      (a) => ts.isJsxAttribute(a) && attributeName(a) === focus,
    );
    if (attr) {
      const evidence = attr.getText(source).replace(/\s+/g, ' ');
      text = `<${node.tagName.getText(source)} … ${evidence} …>`;
    }
  }
  return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
}

export function detect(
  source: ts.SourceFile,
  manifest: Manifest,
  resolve: (tag: ts.JsxTagNameExpression) => string | undefined,
  inspect?: (
    tag: ts.JsxTagNameExpression,
    native: boolean,
    counted: boolean,
    ambiguous: boolean,
  ) => void,
  checker?: ts.TypeChecker,
): Observation[] {
  const rules = new Map<string, Rule[]>();
  for (const component of manifest.components) {
    for (const selector of component.replaces) {
      const rule = parseReplacement(selector);
      if (!rule) continue; // Also validated when loading the manifest.
      const list = rules.get(rule.tag) ?? [];
      list.push({ ...rule, component: component.name });
      rules.set(rule.tag, list);
    }
  }
  const observations: Observation[] = [];
  const props = new Set(manifest.overrideProps);
  const composedChildren = new Map<Opening, string>();
  // Opening tags are visited before their children. A second resolver call
  // for a link's parent would record the same refusal again for each link.
  const owners = new Map<ts.JsxOpeningElement, string>();

  function observe(node: Opening) {
    const tag = node.tagName.getText(source);
    const native = ts.isIdentifier(node.tagName) && /^[a-z]/.test(tag);
    const rule = native ? rawEquivalent(node, rules.get(tag) ?? []) : undefined;
    const component = native ? rule?.component : resolve(node.tagName);
    inspect?.(node.tagName, native, Boolean(component), rule === null);
    if (!component) return;
    if (!native && ts.isJsxOpeningElement(node)) owners.set(node, component);
    let asChild: Observation['asChild'];
    if (!native && writtenAsChild(node)) {
      const child = singleWrittenChild(node);
      const uncertain = literalAttribute(node, 'asChild') !== 'true';
      asChild = { child: child?.tagName.getText(source), uncertain };
      if (child && !uncertain) composedChildren.set(child, tag);
    }
    const spreadProps = native ? undefined : inlineSpreadProps(node, props);
    const composedBy = native ? composedChildren.get(node) : undefined;
    const { overrides, styleOrigins, declarations } = native
      ? { overrides: [], styleOrigins: [], declarations: [] }
      : findOverrides(node, props, checker);
    // A role can be part of the mapping and still matters to the replacement.
    // A dialog spread can also supply a role alongside its open/close handlers.
    const checkRole =
      native &&
      (tag === 'dialog' ||
        node.attributes.properties.some(
          (a) => ts.isJsxAttribute(a) && attributeName(a) === 'role',
        ));
    const roleValue = checkRole ? literalAttribute(node, 'role') : undefined;
    const uncertainRole =
      roleValue === null ||
      roleValue === 'true' ||
      roleValue === 'false' ||
      (roleValue !== undefined && !/^[a-z][a-z0-9-]*(?: [a-z][a-z0-9-]*)*$/i.test(roleValue));
    const role = !uncertainRole && roleValue && roleValue !== tag ? roleValue : undefined;
    const focus =
      (role ? 'role' : undefined) ??
      rule?.attributes.keys().next().value ??
      overrides.find((o) => o.severity === 'high')?.prop ??
      overrides.find((o) => o.severity === 'medium')?.prop ??
      overrides[0]?.prop;
    const start = source.getLineAndCharacterOfPosition(node.getStart(source));
    const parent = ts.isJsxOpeningElement(node) ? node.parent.parent : node.parent;
    // A button can target a form outside its JSX ancestry. A spread can
    // change the effective props, so only flag what the author wrote.
    const buttonProps =
      native && tag === 'button'
        ? node.attributes.properties.filter(ts.isJsxAttribute).map(attributeName)
        : [];
    const nativeLabelParent =
      native &&
      tag === 'input' &&
      ts.isJsxElement(parent) &&
      ts.isIdentifier(parent.openingElement.tagName) &&
      parent.openingElement.tagName.text === 'label';
    const writtenDefaultChecked =
      native &&
      tag === 'input' &&
      node.attributes.properties.some(
        (attr) => ts.isJsxAttribute(attr) && attributeName(attr) === 'defaultChecked',
      );
    let buttonParent: string | undefined;
    if (native && tag === 'a') {
      if (ts.isJsxElement(parent)) {
        const outer = parent.openingElement.tagName;
        const outerName = outer.getText(source);
        const owner = owners.get(parent.openingElement);
        if (
          outerName === 'button' ||
          manifest.components.some((c) => c.name === owner && c.replaces.includes('button'))
        )
          buttonParent = outerName;
      }
    }
    // Written state attributes call for a behavioral check, even when their
    // effective value is dynamic or another spread can change it.
    const buttonStates =
      native && tag === 'button'
        ? buttonStateAttributes.filter((key) => buttonProps.includes(key))
        : [];
    observations.push({
      kind: native ? 'raw' : 'ds',
      component,
      tag,
      overrides,
      ...(role ? { role } : {}),
      ...(uncertainRole ? { uncertainRole } : {}),
      ...(native && tag === 'input' && literalAttribute(node, 'type')?.toLowerCase() === 'number'
        ? { numericInput: true }
        : {}),
      ...(buttonParent ? { buttonParent } : {}),
      ...(buttonProps.includes('form')
        ? { writtenButtonForm: buttonProps.includes('ref') ? 'formAndRef' : 'form' }
        : {}),
      ...(nativeLabelParent ? { nativeLabelParent } : {}),
      ...(writtenDefaultChecked ? { writtenDefaultChecked } : {}),
      ...(asChild ? { asChild } : {}),
      ...(spreadProps ? { inlineSpreadProps: spreadProps } : {}),
      ...(composedBy ? { composedBy } : {}),
      ...(buttonStates.length ? { buttonStates } : {}),
      ...(native &&
      tag === 'a' &&
      matches(node, { tag, component, attributes: new Map([['target', '_blank']]) })
        ? { newTab: true }
        : {}),
      ...(native &&
      tag === 'button' &&
      node.attributes.properties.some((a) => ts.isJsxAttribute(a) && attributeName(a) === 'style')
        ? { styledButton: true }
        : {}),
      ...(styleOrigins.length ? { styleOrigins } : {}),
      ...(declarations.length ? { declarations } : {}),
      line: start.line + 1,
      column: start.character + 1,
      snippet: snippet(node, source, focus),
    });
  }

  function visit(node: ts.Node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) observe(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  return observations;
}
