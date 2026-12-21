import ts from 'typescript';
import {
  bindingKey,
  constant,
  erasedReference,
  memberName,
  outerExpression,
  referencedValue,
  unwrap,
} from './identity.js';

// A source can use one array many times. Index identifiers by their actual
// declarations so that same-named values and type uses cannot affect it.
const bySource = new WeakMap<ts.SourceFile, Map<ts.Declaration, ts.Identifier[]>>();

function references(source: ts.SourceFile, checker: ts.TypeChecker) {
  const cached = bySource.get(source);
  if (cached) return cached;
  const index = new Map<ts.Declaration, ts.Identifier[]>();
  function visit(node: ts.Node) {
    if (erasedReference(node, checker)) return;
    if (ts.isIdentifier(node)) {
      const declaration = referencedValue(node, checker);
      if (declaration && declaration !== node.parent) {
        const uses = index.get(declaration);
        if (uses) uses.push(node);
        else index.set(declaration, [node]);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  bySource.set(source, index);
  return index;
}

// A member inside an assignment pattern can be a destination, even when
// the immediately surrounding syntax looks like a literal or spread.
function written(expr: ts.Expression): boolean {
  const node = outerExpression(expr);
  const parent = node.parent;
  if (ts.isBinaryExpression(parent))
    return (
      parent.left === node &&
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    );
  if (ts.isForOfStatement(parent) || ts.isForInStatement(parent))
    return parent.initializer === node;
  if (ts.isPropertyAssignment(parent) || ts.isSpreadAssignment(parent))
    return written(parent.parent);
  if (ts.isSpreadElement(parent) || ts.isArrayLiteralExpression(parent)) return written(parent);
  return (
    ts.isDeleteExpression(parent) ||
    ts.isPostfixUnaryExpression(parent) ||
    (ts.isPrefixUnaryExpression(parent) &&
      (parent.operator === ts.SyntaxKind.PlusPlusToken ||
        parent.operator === ts.SyntaxKind.MinusMinusToken))
  );
}

// JSX preserves the identity of a prop value. A later own attribute can
// replace that reference before the element becomes accessible.
function overwritten(attr: ts.JsxAttribute, key: string) {
  const props = attr.parent.properties;
  return props.slice(props.indexOf(attr) + 1).some((later) => {
    if (ts.isJsxAttribute(later)) return ts.isIdentifier(later.name) && later.name.text === key;
    const spread = unwrap(later.expression);
    return (
      ts.isObjectLiteralExpression(spread) &&
      spread.properties.some(
        (p) =>
          !ts.isSpreadAssignment(p) && !ts.isComputedPropertyName(p.name) && p.name.text === key,
      )
    );
  });
}

// An owner denotes a path in the original style object. An ownerless
// step is a wrapper (e.g. props.items). Replacing that slot alone does
// not change the original array, but writing through it can.
type Step = { key: string; owner?: ts.ObjectLiteralExpression; element?: boolean };
type Path = readonly Step[];

// JSX can retain an object through props, children or another element.
// A primitive cannot carry its owner with it. Only allow reads of the
// exact field, or a shallow copy of a plain bag alongside another prop.
export function unchangedScalar(
  binding: ts.VariableDeclaration,
  path: Path,
  checker: ts.TypeChecker,
) {
  if (ts.getCombinedModifierFlags(binding) & ts.ModifierFlags.Export) return false;
  const uses = references(binding.getSourceFile(), checker).get(binding);
  return (
    !!uses?.length &&
    uses.every((id) => {
      let node = outerExpression(id);
      const spread = node.parent;
      if (ts.isJsxSpreadAttribute(spread)) {
        // A lone spread may pass the original object as props. A copy
        // still shares nested objects, and spreading can execute getters.
        return (
          path.length === 1 &&
          path[0]?.owner?.properties.every(ts.isPropertyAssignment) &&
          spread.parent.properties.some(
            (p) => ts.isJsxAttribute(p) && ts.isIdentifier(p.name) && p.name.text !== 'key',
          )
        );
      }
      for (const step of path) {
        const member = node.parent;
        if (
          !ts.isPropertyAccessExpression(member) ||
          member.expression !== node ||
          member.name.text !== step.key
        )
          return false;
        node = outerExpression(member);
      }
      return ts.isJsxExpression(node.parent) && ts.isJsxAttribute(node.parent.parent);
    })
  );
}

function separateSibling(owner: ts.ObjectLiteralExpression, key: string) {
  // A getter or method can use this to modify the selected branch.
  let value: ts.Expression | undefined;
  for (const prop of owner.properties) {
    if (
      !ts.isPropertyAssignment(prop) ||
      ts.isComputedPropertyName(prop.name) ||
      prop.name.text === '__proto__'
    )
      return false;
    if (prop.name.text === key) value = unwrap(prop.initializer);
  }
  return (
    !!value &&
    (ts.isLiteralExpression(value) ||
      ts.isArrayLiteralExpression(value) ||
      ts.isObjectLiteralExpression(value) ||
      value.kind === ts.SyntaxKind.FalseKeyword ||
      value.kind === ts.SyntaxKind.TrueKeyword ||
      value.kind === ts.SyntaxKind.NullKeyword)
  );
}

// The tracked reference is either the initial array or one of its initially
// empty nested objects/arrays. The path leads from a use to that reference.
type Target = {
  route: Path;
  value: ts.ArrayLiteralExpression | ts.ObjectLiteralExpression;
  copied?: boolean;
};

function literalIndex(key: string) {
  return /^(0|[1-9]\d*)$/.test(key);
}

function keyOf(
  node: ts.ElementAccessExpression | ts.PropertyAccessExpression,
  checker: ts.TypeChecker,
) {
  const key = memberName(node);
  if (key !== undefined || !ts.isElementAccessExpression(node)) return key;
  let value = unwrap(node.argumentExpression);
  if (ts.isIdentifier(value)) {
    const d = checker.getSymbolAtLocation(value)?.valueDeclaration;
    if (!d || !constant(d) || d.getSourceFile() !== node.getSourceFile()) return;
    value = unwrap(d.initializer);
  }
  if (ts.isNumericLiteral(value) || ts.isStringLiteralLike(value)) return value.text;
}

// A copy shares its entries only when they are objects or arrays.
function flat(array: ts.ArrayLiteralExpression) {
  return array.elements.every((item) => {
    const element = unwrap(item);
    return !ts.isObjectLiteralExpression(element) && !ts.isArrayLiteralExpression(element);
  });
}

/** Only used after every element of the initial array was found empty. */
export function unchangedArray(
  binding: ts.VariableDeclaration,
  path: Path,
  array: ts.ArrayLiteralExpression,
  checker: ts.TypeChecker,
) {
  const index = references(binding.getSourceFile(), checker);
  const active = new Set<ts.Declaration>();
  let remaining = 512;
  function follow(decl: ts.Declaration, target: Target): boolean {
    if (--remaining < 0 || active.size >= 32 || active.has(decl)) return false;
    if (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Export && !target.route[0]?.element)
      return false;
    active.add(decl);
    const safe = (index.get(decl) ?? []).every((id) => read(id, target));
    active.delete(decl);
    return safe;
  }

  // Property access and destructuring have the same identity rules. A
  // write to a wrapper's slot replaces that slot. Following it first and
  // then writing to the selected value can still mutate the original.
  function select(
    target: Target,
    key: string,
    write: boolean,
    use: (child: Target) => boolean,
  ): boolean {
    const [step, ...tail] = target.route;
    if (step) {
      if (key !== step.key) return !step.owner || separateSibling(step.owner, key);
      return write ? !step.owner : use({ ...target, route: tail });
    }
    const { value } = target;
    if (!ts.isArrayLiteralExpression(value)) return false;
    if (key === 'length') return !write || !!target.copied;
    if (!literalIndex(key)) return false;
    if (write) return !!target.copied;
    const item = value.elements[Number(key)];
    if (!item) return true;
    const child = unwrap(item);
    if (!ts.isObjectLiteralExpression(child) && !ts.isArrayLiteralExpression(child)) return true;
    return use({ route: [], value: child });
  }

  function bind(name: ts.BindingName, decl: ts.Declaration, target: Target): boolean {
    if (ts.isIdentifier(name)) return follow(decl, target);
    const tuple = ts.isArrayBindingPattern(name);
    return name.elements.every((part, position) => {
      if (ts.isOmittedExpression(part)) return true;
      if (part.initializer) return false;
      if (part.dotDotDotToken) {
        if (tuple)
          return (
            !target.route.length && ts.isArrayLiteralExpression(target.value) && flat(target.value)
          );
        return !!target.route.length && bind(part.name, part, target);
      }
      const key = tuple ? String(position) : bindingKey(part);
      if (key === undefined) return false;
      return select(target, key, false, (child) => bind(part.name, part, child));
    });
  }

  function read(expr: ts.Expression, target: Target): boolean {
    const node = outerExpression(expr);
    const parent = node.parent;
    const { route, value } = target;
    const [step, ...tail] = route;
    // Follow an expression only when it can return the tracked value.
    if (ts.isConditionalExpression(parent))
      return parent.condition === node || read(parent, target);
    if (ts.isBinaryExpression(parent)) {
      const op = parent.operatorToken.kind;
      if (op === ts.SyntaxKind.AmpersandAmpersandToken && parent.left === node) return true; // Arrays, plain objects and JSX elements are truthy.
      if (
        op === ts.SyntaxKind.AmpersandAmpersandToken ||
        op === ts.SyntaxKind.BarBarToken ||
        op === ts.SyntaxKind.QuestionQuestionToken
      )
        return read(parent, target);
    }
    if (ts.isVariableDeclaration(parent) && parent.initializer === node)
      return constant(parent) && bind(parent.name, parent, target);
    if (
      (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
      parent.expression === node
    ) {
      const key = keyOf(parent, checker);
      if (key === undefined) return false;
      // Even a data field could have been reassigned to a method.
      const member = outerExpression(parent);
      if (
        (ts.isCallExpression(member.parent) && member.parent.expression === member) ||
        (ts.isTaggedTemplateExpression(member.parent) && member.parent.tag === member)
      )
        return false;
      return select(target, key, written(parent), (child) => read(parent, child));
    }
    function wrap(container: ts.Expression, key: string, rest = route) {
      return read(container, { ...target, route: [{ key, element: step?.element }, ...rest] });
    }
    if (ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent)) {
      if (ts.isComputedPropertyName(parent.name) || parent.name.text === '__proto__') return false;
      const object = parent.parent;
      // Accessors and custom iterators can expose a different member
      // than the apparent key or destructuring position.
      if (
        object.properties.some(
          (p) =>
            ts.isGetAccessorDeclaration(p) ||
            ts.isSetAccessorDeclaration(p) ||
            ts.isMethodDeclaration(p) ||
            (!ts.isSpreadAssignment(p) && ts.isComputedPropertyName(p.name)),
        )
      )
        return false;
      return wrap(object, parent.name.text);
    }
    if (ts.isArrayLiteralExpression(parent)) {
      if (parent.elements.some(ts.isSpreadElement)) return false;
      return wrap(parent, String(parent.elements.indexOf(node)));
    }
    if (ts.isJsxExpression(parent) && ts.isJsxAttribute(parent.parent)) {
      const attr = parent.parent;
      if (!ts.isIdentifier(attr.name)) return false;
      if (overwritten(attr, attr.name.text)) return true;
      const opening = attr.parent.parent;
      const element = ts.isJsxOpeningElement(opening) ? opening.parent : opening;
      return read(element, {
        ...target,
        route: [{ key: 'props', element: true }, { key: attr.name.text }, ...route],
      });
    }
    if (ts.isJsxSpreadAttribute(parent) && step) {
      const opening = parent.parent.parent;
      const element = ts.isJsxOpeningElement(opening) ? opening.parent : opening;
      return read(element, {
        ...target,
        route: [{ key: 'props', element: true }, { key: step.key }, ...tail],
      });
    }
    // JSX retains a single child directly, multiple children by index.
    const child = ts.isJsxExpression(parent) ? parent : node;
    if (ts.isJsxElement(child.parent) || ts.isJsxFragment(child.parent)) {
      const owner = child.parent;
      const children = owner.children.filter(
        (c) =>
          !(ts.isJsxExpression(c) && !c.expression) &&
          !(ts.isJsxText(c) && !c.text.trim() && /[\r\n]/.test(c.text)),
      );
      const slots =
        children.length > 1 ? [{ key: String(children.indexOf(child as ts.JsxChild)) }] : [];
      return read(owner, {
        ...target,
        route: [{ key: 'props', element: true }, { key: 'children' }, ...slots, ...route],
      });
    }
    if (ts.isSpreadAssignment(parent)) {
      // A spread always creates a new container. No own properties of an
      // empty object can refer back to it, but nested array entries can.
      if (step) return wrap(parent.parent, step.key, tail);
      return ts.isObjectLiteralExpression(value) || flat(value);
    }
    if (ts.isSpreadElement(parent) && ts.isArrayLiteralExpression(parent.parent) && !step) {
      if (!ts.isArrayLiteralExpression(value)) return false;
      if (flat(value)) return true;
      return (
        parent.parent.elements.length === 1 && read(parent.parent, { ...target, copied: true })
      );
    }
    if (
      ts.isVoidExpression(parent) ||
      ts.isTypeOfExpression(parent) ||
      ts.isExpressionStatement(parent) ||
      (ts.isBinaryExpression(parent) &&
        parent.right === node &&
        parent.operatorToken.kind === ts.SyntaxKind.InKeyword) ||
      (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken)
    )
      return true;
    // Returning or rendering an element is the normal endpoint of a JSX
    // read. A direct array argument or arbitrary style escape is uncertain.
    return !!step?.element;
  }
  return follow(binding, { route: path, value: array });
}
