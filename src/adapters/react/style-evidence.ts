import ts from 'typescript';
import { constant, createReadCheck, unwrap } from './identity.js';
import { importSource } from './imports.js';

// Supplemental review evidence only. Never infer the final CSS cascade or
// change a score based on class contents.
export type Declaration = { property: string; value: string; prop: string; line: number };

function callFrom(call: ts.CallExpression, checker: ts.TypeChecker, pkg: string, name: string) {
  const ref = call.expression;
  if (!ts.isIdentifier(ref)) return false;
  const binding = importSource(ref, checker);
  return binding?.module === pkg && binding.name === name;
}

// As well as JSX, local classes often feed Emotion's string combiner.
// Passing the whole registry or calling any other function stays uncertain.
const readsClasses = createReadCheck(
  (expr, checker) =>
    ts.isPropertyAccessExpression(expr) &&
    ts.isCallExpression(expr.parent) &&
    expr.parent.expression !== expr &&
    callFrom(expr.parent, checker, '@emotion/css', 'cx'),
);

function initializer(id: ts.Expression, checker: ts.TypeChecker, readsOnly = false) {
  if (!ts.isIdentifier(id)) return;
  const decl = checker.getSymbolAtLocation(id)?.valueDeclaration;
  if (!decl || !constant(decl) || decl.getSourceFile() !== id.getSourceFile()) return;
  if (readsOnly && !readsClasses(decl, checker)) return;
  return unwrap(decl.initializer);
}

// A later spread or computed key can replace any earlier property.
function knownProperties(obj: ts.ObjectLiteralExpression) {
  const result = new Map<string, ts.PropertyAssignment>();
  for (const item of obj.properties) {
    if (ts.isSpreadAssignment(item) || ts.isComputedPropertyName(item.name)) result.clear();
    else if (ts.isPropertyAssignment(item)) result.set(item.name.text, item);
    else result.delete(item.name.text);
  }
  return result;
}

// A direct Emotion class, or a class selected from a local useStyles2
// factory. Require a single return value and a static key.
function classObject(expr: ts.Expression, checker: ts.TypeChecker) {
  let css = expr;
  if (ts.isPropertyAccessExpression(expr)) {
    const hook = initializer(expr.expression, checker, true);
    if (
      !hook ||
      !ts.isCallExpression(hook) ||
      !callFrom(hook, checker, '@grafana/ui', 'useStyles2')
    )
      return;
    const factory = hook.arguments[0];
    if (!factory) return;
    const fn = initializer(factory, checker);
    if (!fn || !ts.isArrowFunction(fn) || fn.modifiers?.length) return;
    let returned = fn.body;
    if (ts.isBlock(returned)) {
      const [statement] = returned.statements;
      if (
        returned.statements.length !== 1 ||
        !statement ||
        !ts.isReturnStatement(statement) ||
        !statement.expression
      )
        return;
      returned = statement.expression;
    }
    const body = unwrap(returned);
    if (!ts.isObjectLiteralExpression(body)) return;
    const selected = knownProperties(body).get(expr.name.text);
    if (!selected) return;
    css = unwrap(selected.initializer);
  }
  if (
    !ts.isCallExpression(css) ||
    !callFrom(css, checker, '@emotion/css', 'css') ||
    css.arguments.length !== 1
  )
    return;
  return unwrap(css.arguments[0]!);
}

const dimension =
  /^(?:(?:min|max)?(?:width|height)|fontSize|lineHeight|letterSpacing|border(?:[a-z]*)(?:Width|Radius)|(?:margin|padding|gap|inset)[a-z]*|top|right|bottom|left)$/i;
const size = /^-?(?:\d*\.)?\d+(?:px|r?em|vh|vw|vmin|vmax|ch|ex|pt|cm|mm|in|%)$/i;
const color = /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;

export function styleEvidence(
  prop: string,
  expr: ts.Expression,
  checker: ts.TypeChecker,
): Declaration[] {
  if (!['className', 'style', 'css', 'sx'].includes(prop)) return [];
  const value = unwrap(expr);
  const obj = prop === 'className' ? classObject(value, checker) : value;
  if (!obj || !ts.isObjectLiteralExpression(obj)) return [];
  const result: Declaration[] = [];
  for (const [property, item] of knownProperties(obj)) {
    const v = unwrap(item.initializer);
    if (ts.isNumericLiteral(v) && dimension.test(property)) {
      // sx numbers may be theme indices or fractions. Never pool them with px.
      if (prop === 'sx' && Number(v.text) !== 0) continue;
    } else if (
      !ts.isStringLiteralLike(v) ||
      !(
        (dimension.test(property) && size.test(v.text)) ||
        (/^(?:color|background|[a-z]+Color|fill|stroke)$/.test(property) && color.test(v.text))
      )
    )
      continue;
    const line = item.getSourceFile().getLineAndCharacterOfPosition(item.getStart()).line + 1;
    result.push({
      property,
      value: ts.isNumericLiteral(v) ? v.text : JSON.stringify(v.text),
      prop,
      line,
    });
  }
  return result;
}
