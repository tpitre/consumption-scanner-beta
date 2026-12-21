import ts from 'typescript';

// TypeScript emits a local capture for "import Action = UI.Button".
// The require form loads a module instead and is outside ESM resolution.
export function internalImport(node: ts.ImportEqualsDeclaration) {
  let base = node.moduleReference;
  if (node.isTypeOnly || ts.isExternalModuleReference(base)) return;
  const path: string[] = [];
  while (ts.isQualifiedName(base)) {
    path.unshift(base.right.text);
    base = base.left;
  }
  return { base, path };
}

// A type-only namespace can merge with an import or local value without
// emitting code. A merged namespace with any live part can have both flags.
export function erasedNamespace(node: ts.Node, checker: ts.TypeChecker) {
  if (!ts.isModuleDeclaration(node) || !ts.isIdentifier(node.name) || !node.body) return false;
  const flags = checker.getSymbolAtLocation(node.name)?.flags ?? 0;
  return !!(flags & ts.SymbolFlags.NamespaceModule) && !(flags & ts.SymbolFlags.ValueModule);
}

// In JS and JSX, TypeScript can merge a JSDoc type with a value import
// or give the type its own export symbol. Neither creates a runtime value.
export function erasedBindingDeclaration(node: ts.Node, checker: ts.TypeChecker) {
  return (
    ts.isTypeAliasDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isJSDocTypedefTag(node) ||
    ts.isJSDocCallbackTag(node) ||
    ts.isJSDocEnumTag(node) ||
    erasedNamespace(node, checker)
  );
}

// Grouping and erased type syntax preserve the value in both directions.
function transparent(node: ts.Node) {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isExpressionWithTypeArguments(node)
  );
}

export function unwrap(node: ts.Expression): ts.Expression {
  while (transparent(node)) node = node.expression;
  return node;
}

export function outerExpression(node: ts.Expression): ts.Expression {
  while (transparent(node.parent) && node.parent.expression === node) node = node.parent;
  return node;
}

export function constant(
  node: ts.Node,
): node is ts.VariableDeclaration & { initializer: ts.Expression } {
  return (
    ts.isVariableDeclaration(node) &&
    !!node.initializer &&
    ts.isVariableDeclarationList(node.parent) &&
    !!(node.parent.flags & ts.NodeFlags.Const)
  );
}

/** A computed key must itself be a string literal after type erasure. */
function literalKey(expr: ts.Expression) {
  const key = unwrap(expr);
  return ts.isStringLiteralLike(key) ? key.text : undefined;
}

// Use the same rule for a selected component and a reference that could
// change it through a destructured JSX prop.
export function propertyKey(key: ts.PropertyName | ts.BindingName) {
  if (ts.isIdentifier(key) || ts.isStringLiteral(key)) return key.text;
  if (ts.isComputedPropertyName(key)) return literalKey(key.expression);
}

export function bindingKey(part: ts.BindingElement) {
  return propertyKey(part.propertyName ?? part.name);
}

export function memberName(node: ts.Expression) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node)) return literalKey(node.argumentExpression);
}

export function access(node: ts.Expression) {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

// Reading a JSX attribute normally leaves its binding alone. But an element
// can retain that very object. A write through item.props.controls.Button
// changes controls, whereas replacing item.props.controls does not.
function directSelection(node: ts.Expression, checker: ts.TypeChecker) {
  if (!access(node)) return;
  const props = unwrap(node.expression);
  if (!access(props) || memberName(props) !== 'props') return;
  let element = unwrap(props.expression);
  if (ts.isIdentifier(element)) {
    const binding = checker.getSymbolAtLocation(element)?.valueDeclaration;
    if (!binding || !constant(binding)) return;
    element = unwrap(binding.initializer);
  }
  return { element, key: memberName(node) };
}

// Resolve just the two segments of element.props.key, walking backwards
// through local constants. The bound also stops cycles in incomplete code.
function aliasedSelection(node: ts.Expression, checker: ts.TypeChecker, nested: readonly string[]) {
  const path = [...nested];
  let expr = node;
  for (let steps = 0; steps < 16; steps++) {
    if (ts.isJsxElement(expr) || ts.isJsxSelfClosingElement(expr))
      return path.length === 2 && path[1] === 'props' ? { element: expr, key: path[0] } : undefined;
    if (access(expr)) {
      const name = memberName(expr);
      if (!name || path.length > 1 || (path.length === 1 && name !== 'props')) return;
      path.push(name);
      expr = unwrap(expr.expression);
      continue;
    }
    // A shallow copy keeps references inside an object but replaces the
    // object itself. Copying props retains kit, copying props.kit does not.
    if (ts.isObjectLiteralExpression(expr) && expr.properties.length === 1) {
      const only = expr.properties[0]!;
      if (!path.length || !ts.isSpreadAssignment(only)) return;
      expr = unwrap(only.expression);
      continue;
    }
    if (!ts.isIdentifier(expr)) return;
    const binding = checker.getSymbolAtLocation(expr)?.valueDeclaration;
    if (!binding) return;
    if (constant(binding)) {
      expr = unwrap(binding.initializer);
      continue;
    }
    if (
      !ts.isBindingElement(binding) ||
      !ts.isObjectBindingPattern(binding.parent) ||
      !constant(binding.parent.parent) ||
      binding.initializer
    )
      return;
    if (binding.dotDotDotToken) {
      const retained = path.at(-1);
      if (
        !retained ||
        binding.parent.elements.some((part) => {
          if (part === binding) return false;
          const key = bindingKey(part);
          return key === undefined || key === retained;
        })
      )
        return;
    } else {
      const name = bindingKey(binding);
      if (name === undefined || path.length > 1 || (path.length === 1 && name !== 'props')) return;
      path.push(name);
    }
    expr = unwrap(binding.parent.parent.initializer);
  }
}

function retainedProp(
  node: ts.Expression,
  checker: ts.TypeChecker,
  aliases = false,
  nested: readonly string[] = [],
) {
  const selection = aliases
    ? aliasedSelection(node, checker, nested)
    : directSelection(node, checker);
  if (!selection) return;
  const { element, key } = selection;
  if (!ts.isJsxElement(element) && !ts.isJsxSelfClosingElement(element)) return;
  const opening = ts.isJsxElement(element) ? element.openingElement : element;
  if (!key) return;
  const attributes = opening.attributes.properties;
  for (let i = attributes.length - 1; i >= 0; i--) {
    const attr = attributes[i]!;
    if (ts.isJsxSpreadAttribute(attr)) {
      // A later known own key replaces the earlier reference. An unknown
      // spread may still leave the original reachable.
      const spread = unwrap(attr.expression);
      if (
        ts.isObjectLiteralExpression(spread) &&
        spread.properties.some(
          (p) =>
            !ts.isSpreadAssignment(p) && !ts.isComputedPropertyName(p.name) && p.name.text === key,
        )
      )
        return;
      continue;
    }
    if (!ts.isIdentifier(attr.name) || attr.name.text !== key) continue;
    if (!attr.initializer || !ts.isJsxExpression(attr.initializer)) return;
    const value = attr.initializer.expression && unwrap(attr.initializer.expression);
    return value && ts.isIdentifier(value)
      ? checker.getSymbolAtLocation(value)?.valueDeclaration
      : undefined;
  }
}

// A named read can reach an inherited getter. Copying own values cannot.
// An unknown computed key is distinct from copying all enumerable values.
const ownValues = Symbol();
const jsonHook = Symbol();
type ReadKey = string | undefined | typeof ownValues | typeof jsonHook;
type Read = (base: ts.Expression, key: ReadKey, nested?: readonly string[]) => void;

// Match literal array positions only. A hole skips an item, a rest collects
// references, and a source spread makes subsequent positions uncertain.
function destructure(base: ts.Expression, target: ts.Node, read: Read) {
  let pattern: ts.Node = ts.isExpression(target) ? unwrap(target) : target;
  if (ts.isBinaryExpression(pattern) && pattern.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    pattern = unwrap(pattern.left);
  if (ts.isObjectBindingPattern(pattern) || ts.isObjectLiteralExpression(pattern))
    return patternReads(base, pattern, read);
  if (!ts.isArrayBindingPattern(pattern) && !ts.isArrayLiteralExpression(pattern)) return;
  const source = unwrap(base);
  if (!ts.isArrayLiteralExpression(source)) return;
  for (const [i, part] of pattern.elements.entries()) {
    const item = source.elements[i];
    if (!item || ts.isSpreadElement(item)) break;
    if (ts.isOmittedExpression(part) || ts.isOmittedExpression(item)) continue;
    if (ts.isSpreadElement(part) || (ts.isBindingElement(part) && part.dotDotDotToken)) break;
    destructure(item, ts.isBindingElement(part) ? part.name : part, read);
  }
}

function patternReads(
  base: ts.Expression,
  pattern: ts.ObjectBindingOrAssignmentPattern,
  read: Read,
  nested: readonly string[] = [],
) {
  const parts = ts.isObjectBindingPattern(pattern) ? pattern.elements : pattern.properties;
  for (const part of parts) {
    if (ts.isSpreadAssignment(part) || (ts.isBindingElement(part) && part.dotDotDotToken)) {
      read(base, ownValues, nested);
      continue;
    }
    const key = ts.isBindingElement(part) ? bindingKey(part) : propertyKey(part.name);
    read(base, key, nested);
    // Only the two segments in element.props.key can identify a retained value.
    if (key === undefined || nested.length >= 2) continue;
    let value: ts.Node = ts.isPropertyAssignment(part) ? unwrap(part.initializer) : part.name;
    if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      value = unwrap(value.left);
    if (ts.isObjectBindingPattern(value) || ts.isObjectLiteralExpression(value))
      patternReads(base, value, read, [key, ...nested]);
  }
}

function builtinMethod(call: ts.CallExpression, checker: ts.TypeChecker) {
  const method = unwrap(call.expression);
  if (!access(method)) return;
  const base = unwrap(method.expression);
  if (
    !ts.isIdentifier(base) ||
    (base.text !== 'Object' && base.text !== 'Reflect' && base.text !== 'JSON') ||
    checker.getSymbolAtLocation(base)
  )
    return;
  return base.text + '.' + memberName(method);
}

// A getter can change a sibling or expose its receiver through `this`.
// Index each object once, even when many JSX tags read different fields.
function getterCheck(initializer: ts.Expression) {
  const object = unwrap(initializer);
  if (!ts.isObjectLiteralExpression(object)) return;
  const own = new Set<string>();
  const getters = new Set<string>();
  let inherited = false;
  for (const prop of object.properties) {
    if (ts.isSpreadAssignment(prop)) continue;
    const name = prop.name;
    const computed = ts.isComputedPropertyName(name);
    const key = computed ? literalKey(name.expression) : name.text;
    if (ts.isGetAccessorDeclaration(prop)) {
      if (key === undefined) return () => true;
      getters.add(key);
    }
    // A computed ["__proto__"] is ordinary data, unlike a prototype setter.
    if (!computed && ts.isPropertyAssignment(prop) && key === '__proto__') inherited = true;
    else if (key !== undefined) own.add(key);
  }
  const hook = inherited || own.has('toJSON');
  if (getters.size || hook)
    return (key: ReadKey) => {
      if (key === jsonHook) return hook;
      if (key === ownValues) return getters.size > 0;
      if (key === undefined) return getters.size > 0 || inherited;
      return getters.has(key) || (inherited && !own.has(key));
    };
}

// A direct alias or function argument can escape. For writes and method
// calls check the receiving object, leaving unrelated props and reads alone.
function checkPropUses(
  node: ts.Node,
  checker: ts.TypeChecker,
  expose: (expr: ts.Expression, write?: boolean) => void,
  read: Read,
  restTargets: Set<ts.SpreadAssignment>,
) {
  function receiver(expr: ts.Expression, write = true) {
    const target = unwrap(expr);
    if (access(target)) expose(target.expression, write);
  }
  // Follow destinations only. The visitor checks nested default assignments
  // separately. Keys, default values and iteration sources aren't writes.
  function destination(expr: ts.Expression) {
    const target = unwrap(expr);
    if (ts.isObjectLiteralExpression(target)) {
      for (const prop of target.properties) {
        if (ts.isPropertyAssignment(prop)) destination(prop.initializer);
        else if (ts.isSpreadAssignment(prop)) {
          restTargets.add(prop);
          destination(prop.expression);
        }
      }
    } else if (ts.isArrayLiteralExpression(target)) {
      for (const part of target.elements)
        destination(ts.isSpreadElement(part) ? part.expression : part);
    } else receiver(target);
  }
  if (ts.isVariableDeclaration(node) && node.initializer) {
    if (ts.isIdentifier(node.name)) expose(node.initializer);
    else destructure(node.initializer, node.name, read);
  } else if (
    ts.isJsxSpreadAttribute(node) ||
    (ts.isSpreadAssignment(node) && !restTargets.has(node))
  ) {
    read(node.expression, ownValues);
  } else if (ts.isCallExpression(node)) {
    const method = builtinMethod(node, checker);
    if (method === 'JSON.stringify' && node.arguments[0]) {
      // Serialization looks up and can call toJSON even with an empty list.
      // A property list selects named values, including inherited ones.
      const [value, replacer] = node.arguments;
      read(value, jsonHook);
      const list = replacer && unwrap(replacer);
      if (list && ts.isArrayLiteralExpression(list)) {
        for (const key of list.elements) read(value, literalKey(key));
      } else read(value, list && list.kind !== ts.SyntaxKind.NullKeyword ? undefined : ownValues);
    }
    const mutates =
      method &&
      [
        'Object.assign',
        'Object.defineProperty',
        'Object.defineProperties',
        'Reflect.set',
        'Reflect.defineProperty',
        'Reflect.deleteProperty',
      ].includes(method);
    node.arguments.forEach((arg, index) => {
      if (
        (method === 'Object.assign' && index > 0) ||
        (index === 0 && (method === 'Object.values' || method === 'Object.entries'))
      ) {
        read(arg, ownValues);
      } else expose(arg, !!mutates && index === 0);
    });
    receiver(node.expression, false);
  } else if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  ) {
    const target = unwrap(node.left);
    if (ts.isObjectLiteralExpression(target)) {
      patternReads(node.right, target, read);
      // A discarded assignment reads fields. Its result can expose the
      // entire object if it is saved, returned or passed on instead.
      if (!ts.isExpressionStatement(outerExpression(node).parent)) expose(node.right);
    } else {
      if (ts.isArrayLiteralExpression(target)) destructure(node.right, target, read);
      expose(node.right);
    }
    destination(target);
  } else if (ts.isForOfStatement(node) || ts.isForInStatement(node)) {
    if (!ts.isVariableDeclarationList(node.initializer)) destination(node.initializer);
    if (ts.isForOfStatement(node)) {
      const pattern = ts.isVariableDeclarationList(node.initializer)
        ? node.initializer.declarations[0]?.name
        : node.initializer;
      const source = unwrap(node.expression);
      if (pattern && ts.isArrayLiteralExpression(source))
        for (const item of source.elements)
          if (!ts.isSpreadElement(item)) destructure(item, pattern, read);
    }
  } else if (ts.isDeleteExpression(node)) receiver(node.expression);
  else if (
    ts.isPostfixUnaryExpression(node) ||
    (ts.isPrefixUnaryExpression(node) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken))
  )
    receiver(node.operand);
}

// Type syntax may share a symbol with a runtime value. A class extends
// expression and a mixed value export still have runtime uses.
export function erasedReference(node: ts.Node, checker: ts.TypeChecker) {
  return (
    erasedNamespace(node, checker) ||
    ts.isTypeQueryNode(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeReferenceNode(node) ||
    ts.isTypeOnlyImportOrExportDeclaration(node) ||
    (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ImplementsKeyword)
  );
}

export function referencedValue(id: ts.Identifier, checker: ts.TypeChecker) {
  const symbol = ts.isShorthandPropertyAssignment(id.parent)
    ? checker.getShorthandAssignmentValueSymbol(id.parent)
    : ts.isExportSpecifier(id.parent)
      ? checker.getExportSpecifierLocalTargetSymbol(id.parent)
      : checker.getSymbolAtLocation(id);
  return symbol?.valueDeclaration;
}

// A local choice of tag is a render-only read when the JSX goes straight
// into the return tree. Another component could retain a child element.
function returnedTag(tag: ts.JsxOpeningElement | ts.JsxClosingElement | ts.JsxSelfClosingElement) {
  let element: ts.Expression = ts.isJsxSelfClosingElement(tag) ? tag : tag.parent;
  while (ts.isJsxElement(element.parent) || ts.isJsxFragment(element.parent)) {
    const container = element.parent;
    if (ts.isJsxElement(container)) {
      const name = container.openingElement.tagName;
      if (!ts.isIdentifier(name) || !/^[a-z]/.test(name.text)) return false;
    }
    element = container;
  }
  const result = outerExpression(element);
  const parent = result.parent;
  return ts.isReturnStatement(parent) || (ts.isArrowFunction(parent) && parent.body === result);
}

// A const object can still be mutated. For a registry or apparently empty
// style, require all references in the file to be direct JSX reads.
// An assignment, passing to another function, or an escape to another file
// makes the initializer insufficient evidence.
export function createReadCheck(
  alsoRead?: (expr: ts.Expression, checker: ts.TypeChecker) => boolean,
  options?: {
    membersOnly?: boolean;
    retainedAliases?: boolean;
    directTagsOnly?: true | 'returned';
  },
) {
  const escapes = new WeakMap<ts.SourceFile, Set<ts.Declaration>>();
  return function check(node: ts.VariableDeclaration, checker: ts.TypeChecker) {
    if (!ts.isIdentifier(node.name) || ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export)
      return false;
    const source = node.getSourceFile();
    let excluded = escapes.get(source);
    if (!excluded) {
      const other = new Set<ts.Declaration>();
      const getters = new Map<ts.Declaration, (key: ReadKey) => boolean>();
      const reads: { base: ts.Expression; key: ReadKey; nested?: readonly string[] }[] = [];
      const read: Read = (base, key, nested) => reads.push({ base, key, nested });
      const restTargets = new Set<ts.SpreadAssignment>();
      const expose = (expr: ts.Expression, write = false) => {
        const declaration = retainedProp(unwrap(expr), checker, write && options?.retainedAliases);
        if (declaration) other.add(declaration);
      };
      const visit = (child: ts.Node) => {
        if (erasedReference(child, checker)) return;
        checkPropUses(child, checker, expose, read, restTargets);
        if (constant(child)) {
          const test = getterCheck(child.initializer);
          if (test) getters.set(child, test);
        }
        if (ts.isPropertyAccessExpression(child) || ts.isElementAccessExpression(child))
          read(child.expression, memberName(child));
        if (
          ts.isIdentifier(child) &&
          !(ts.isVariableDeclaration(child.parent) && child.parent.name === child)
        ) {
          let expr: ts.Expression = child;
          while (ts.isPropertyAccessExpression(expr.parent) && expr.parent.expression === expr)
            expr = expr.parent;
          // Only a direct JSX read may look through grouping on a receiver
          // or on the whole value. Alias checks still see the original syntax.
          let value = outerExpression(expr);
          while (ts.isPropertyAccessExpression(value.parent) && value.parent.expression === value)
            value = outerExpression(value.parent);
          const parent = value.parent;
          const tagRead =
            (ts.isJsxOpeningElement(parent) ||
              ts.isJsxClosingElement(parent) ||
              ts.isJsxSelfClosingElement(parent)) &&
            parent.tagName === value;
          const jsxRead = options?.directTagsOnly
            ? tagRead &&
              ts.isIdentifier(value) &&
              (options.directTagsOnly !== 'returned' || returnedTag(parent))
            : tagRead || (ts.isJsxExpression(parent) && ts.isJsxAttribute(parent.parent));
          const permitted =
            jsxRead && (!options?.membersOnly || ts.isPropertyAccessExpression(unwrap(value)));
          if (!permitted && !alsoRead?.(expr, checker)) {
            const declaration = referencedValue(child, checker);
            if (declaration) other.add(declaration);
          }
        }
        ts.forEachChild(child, visit);
      };
      visit(source);
      // A JSX member read is normally safe. Check the actual receiver, including
      // a registry retained by an element or a local alias of its props.
      if (getters.size) {
        for (const { base: receiver, key, nested } of reads) {
          const base = unwrap(receiver);
          const direct =
            !nested?.length &&
            ts.isIdentifier(base) &&
            checker.getSymbolAtLocation(base)?.valueDeclaration;
          const owner =
            direct && getters.has(direct) ? direct : retainedProp(base, checker, true, nested);
          if (owner && getters.get(owner)?.(key)) other.add(owner);
        }
      }
      excluded = other;
      escapes.set(source, other);
    }
    return !excluded.has(node);
  };
}

// An element can retain either a component registry or an empty style.
// A write through a local props alias invalidates both kinds of evidence.
export const onlyJsxReads = createReadCheck(undefined, { retainedAliases: true });
