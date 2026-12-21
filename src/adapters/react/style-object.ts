import ts from 'typescript';

import { constant, unwrap } from './identity.js';

// Follow a same-file const initializer or a literal property path. Never search
// sibling styles for evidence when a specific branch is selected.
export function localStyle(
  expr: ts.Expression,
  checker: ts.TypeChecker,
  emptyScalar?: (value: ts.Expression) => boolean,
) {
  let node = unwrap(expr);
  const keys: string[] = [];
  while (ts.isPropertyAccessExpression(node)) {
    keys.unshift(node.name.text);
    node = unwrap(node.expression);
  }
  if (!ts.isIdentifier(node)) return;
  const binding = checker.getSymbolAtLocation(node)?.valueDeclaration;
  if (!binding || !constant(binding) || binding.getSourceFile() !== expr.getSourceFile()) return;
  let value = unwrap(binding.initializer);
  const path: { key: string; owner: ts.ObjectLiteralExpression }[] = [];
  for (const key of keys) {
    if (!ts.isObjectLiteralExpression(value)) return;
    let selected: ts.Expression | undefined;
    for (const entry of value.properties) {
      if (ts.isSpreadAssignment(entry) || ts.isComputedPropertyName(entry.name))
        selected = undefined;
      else if (entry.name.text === key)
        selected = ts.isPropertyAssignment(entry) ? entry.initializer : undefined;
    }
    if (!selected) return;
    path.push({ key, owner: value });
    value = unwrap(selected);
  }
  // Only the override check opts into scalar emptiness. Token extraction
  // follows containers. An object literal __proto__ setter is not a data field.
  if (
    ts.isObjectLiteralExpression(value) ||
    ts.isArrayLiteralExpression(value) ||
    (emptyScalar?.(value) && !keys.includes('__proto__'))
  )
    return { value, binding, path };
}

// Style callbacks can use a concise expression or explicit return statements.
// A nested function returns to its own caller, not to the style consumer.
export function styleReturns(callback: ts.ArrowFunction | ts.FunctionExpression) {
  if (!ts.isBlock(callback.body)) return [callback.body];
  const expressions: ts.Expression[] = [];
  function visit(node: ts.Node) {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node)) {
      if (node.expression) expressions.push(node.expression);
    } else ts.forEachChild(node, visit);
  }
  visit(callback.body);
  return expressions;
}
