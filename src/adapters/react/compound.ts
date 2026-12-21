import ts from 'typescript';
import { relative, sep } from 'node:path';
import {
  access,
  bindingKey,
  constant,
  createReadCheck,
  erasedNamespace,
  internalImport,
  memberName,
  outerExpression,
  propertyKey,
  referencedValue,
  unwrap,
} from './identity.js';

export type CompoundReference = {
  components: readonly string[];
  namespace: boolean;
};

type ResolveReference = (node: ts.Expression, path?: string[]) => CompoundReference | undefined;
type CompoundCauses = Map<string, Set<ts.Expression>>;

/** Keep bounded examples per declared member, including through related routes. */
export function rememberCompoundCause(
  causes: CompoundCauses,
  component: string,
  reference: ts.Expression,
) {
  const examples = causes.get(component) ?? new Set<ts.Expression>();
  if (examples.size < 4) examples.add(reference);
  causes.set(component, examples);
}

/** Group only references associated with member sites that were actually withheld. */
export function compoundReferenceExamples(root: string) {
  const groups = new Map<ts.Expression, Set<string>>();
  return {
    add(component: string, references: Iterable<ts.Expression> = []) {
      for (const reference of references) {
        const labels = groups.get(reference) ?? new Set<string>();
        labels.add(component);
        groups.set(reference, labels);
      }
    },
    rows() {
      return [...groups]
        .map(([reference, labels]) => {
          const source = reference.getSourceFile();
          const file = relative(root, source.fileName).split(sep).join('/');
          const position = source.getLineAndCharacterOfPosition(reference.getStart());
          const members = [...labels].sort();
          return {
            file,
            line: position.line + 1,
            column: position.character + 1,
            label:
              members.slice(0, 4).join(', ') +
              (members.length > 4 ? ' and ' + (members.length - 4) + ' more' : ''),
          };
        })
        .sort((a, b) =>
          a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.column - b.column,
        )
        .map(
          ({ file, line, column, label }) => file + ':' + line + ':' + column + ' (' + label + ')',
        );
    },
  };
}

function valueIdentifier(node: ts.Identifier) {
  const parent = node.parent;
  if (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node) ||
    (ts.isVariableDeclaration(parent) && parent.name === node) ||
    (ts.isBindingElement(parent) && (parent.name === node || parent.propertyName === node)) ||
    (ts.isJsxAttribute(parent) && parent.name === node)
  )
    return false;
  return true;
}

function jsxTag(value: ts.Expression) {
  const parent = value.parent;
  return (
    (ts.isJsxOpeningElement(parent) ||
      ts.isJsxClosingElement(parent) ||
      ts.isJsxSelfClosingElement(parent)) &&
    parent.tagName === value
  );
}

const returnedTags = createReadCheck(undefined, { directTagsOnly: 'returned' });

// Trace possible JSX values only when the mutation guard needs an element
// type. A caller can bypass React rendering and read makeElement().type.
// Keep every local assignment and return branch, without running user code.
export function elementTypes(checker: ts.TypeChecker) {
  const assignments = new Map<ts.SourceFile, Map<ts.Declaration, ts.Expression[]>>();
  function writes(declaration: ts.Declaration) {
    const file = declaration.getSourceFile();
    if (!assignments.has(file)) {
      const values = new Map<ts.Declaration, ts.Expression[]>();
      function visit(node: ts.Node) {
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          const left = unwrap(node.left);
          const target = ts.isIdentifier(left) && referencedValue(left, checker);
          if (target) {
            const list = values.get(target) ?? [];
            list.push(node.right);
            values.set(target, list);
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(file);
      assignments.set(file, values);
    }
    return assignments.get(file)!.get(declaration) ?? [];
  }

  function alternatives(start: ts.Node, calls: boolean) {
    const values = new Set<ts.Node>([start]);
    function returns(node: ts.Node) {
      if (ts.isFunctionLike(node)) return;
      if (ts.isReturnStatement(node) && node.expression) values.add(node.expression);
      else ts.forEachChild(node, returns);
    }
    for (const node of values) {
      if (ts.isIdentifier(node)) {
        const declaration = referencedValue(node, checker);
        if (!declaration) continue;
        if (ts.isFunctionDeclaration(declaration)) values.add(declaration);
        if (ts.isVariableDeclaration(declaration)) {
          if (declaration.initializer) values.add(declaration.initializer);
          if (!constant(declaration)) for (const write of writes(declaration)) values.add(write);
        }
      } else if (ts.isConditionalExpression(node)) {
        values.add(node.whenTrue);
        values.add(node.whenFalse);
      } else if (calls && ts.isCallExpression(node)) {
        for (const callee of alternatives(node.expression, false)) {
          if (
            (ts.isFunctionDeclaration(callee) ||
              ts.isArrowFunction(callee) ||
              ts.isFunctionExpression(callee)) &&
            callee.body
          ) {
            if (ts.isBlock(callee.body)) returns(callee.body);
            else values.add(callee.body);
          }
        }
      } else if (ts.isExpression(node)) values.add(unwrap(node));
    }
    return values;
  }

  return (base: ts.Node, path: string[]) => {
    let index = 0;
    while (path[index] === 'props' && path[index + 1] === 'children') index += 2;
    if (path[index] !== 'type') return;
    let options = alternatives(base, true);
    for (let depth = 0; depth < index; depth += 2) {
      const children = new Set<ts.Node>();
      for (const value of options) {
        if (!ts.isJsxElement(value) && !ts.isJsxFragment(value)) continue;
        for (const child of value.children) {
          if (ts.isJsxExpression(child) && child.expression) {
            for (const item of alternatives(child.expression, true)) children.add(item);
          } else children.add(child);
        }
      }
      options = children;
    }
    const tags = new Set<ts.Node>();
    for (const value of options) {
      if (!ts.isJsxElement(value) && !ts.isJsxSelfClosingElement(value)) continue;
      const tag = ts.isJsxElement(value) ? value.openingElement.tagName : value.tagName;
      if (ts.isIdentifier(tag) && /^[a-z]/.test(tag.text)) continue;
      for (const possible of alternatives(tag, false)) {
        if (ts.isIdentifier(possible) || (ts.isExpression(possible) && access(possible)))
          tags.add(possible);
      }
    }
    return { tags, members: path.slice(index + 1) };
  };
}

// Exact const captures (including {type: Alias}) are resolved at their uses.
// A spread, dynamic key or other pattern can copy the element's type
// without leaving a binding we can follow.
function copiedType(node: ts.Node) {
  if (ts.isSpreadAssignment(node) || ts.isJsxSpreadAttribute(node)) return node.expression;
  if (ts.isElementAccessExpression(node) && memberName(node) === undefined) return node.expression;
  if (ts.isVariableDeclaration(node) && node.initializer && ts.isObjectBindingPattern(node.name)) {
    const selected = node.name.elements.some((part) => bindingKey(part) === 'type');
    for (const part of node.name.elements) {
      if (part.dotDotDotToken) {
        if (!selected) return node.initializer;
        continue;
      }
      const key = bindingKey(part);
      if (
        key === undefined ||
        (key === 'type' && (!constant(node) || part.initializer || !ts.isIdentifier(part.name)))
      )
        return node.initializer;
    }
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    const left = unwrap(node.left);
    if (
      ts.isObjectLiteralExpression(left) &&
      left.properties.some((part) => {
        if (ts.isSpreadAssignment(part)) return true;
        const key = propertyKey(part.name);
        return key === undefined || key === 'type';
      })
    )
      return node.right;
  }
}

function readOnly(value: ts.Expression, checker: ts.TypeChecker) {
  const parent = value.parent;
  if (ts.isTypeOfExpression(parent) || ts.isIfStatement(parent)) return true;
  if (ts.isPrefixUnaryExpression(parent)) return parent.operator === ts.SyntaxKind.ExclamationToken;
  if (ts.isBinaryExpression(parent))
    return (
      parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      parent.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken
    );
  // A tag receives the original value. Only ordinary interpolation coerces it.
  if (ts.isTemplateSpan(parent))
    return access(unwrap(value)) && !ts.isTaggedTemplateExpression(parent.parent.parent);
  if (!ts.isConditionalExpression(parent)) return false;
  if (parent.condition === value) return true;
  // Never credit the chosen tag. Just avoid invalidating independent static
  // sites if this local choice can only be used to render a returned element.
  const choice = outerExpression(parent);
  const target = choice.parent;
  return constant(target) && target.initializer === choice && returnedTags(target, checker);
}

/** A compound root can be changed through an alias, even though its import
 * binding is immutable. Check the references in the complete eligible scope
 * before crediting the declared members. A direct static metadata read in
 * a JSX tag or string template assumes the external API has ordinary reads.
 * Arbitrary escapes or writes through an object or member are uncertain. */
export function changedCompounds(
  sources: Iterable<ts.SourceFile>,
  checker: ts.TypeChecker,
  resolve: ResolveReference,
  registryReads: (node: ts.VariableDeclaration, checker: ts.TypeChecker) => boolean,
  confinedStyledMember: (value: ts.Expression) => boolean,
) {
  const unsafe: CompoundCauses = new Map();

  function registryUse(value: ts.Expression) {
    const property = value.parent;
    if (
      !(ts.isPropertyAssignment(property) && property.initializer === value) &&
      !(ts.isShorthandPropertyAssignment(property) && property.name === value)
    )
      return false;
    const object = property.parent;
    if (!ts.isObjectLiteralExpression(object)) return false;
    const literal = outerExpression(object);
    const declaration = literal.parent;
    return (
      constant(declaration) &&
      declaration.initializer === literal &&
      registryReads(declaration, checker)
    );
  }

  function unsafeReference(initial: ts.Expression, match: CompoundReference) {
    let value = outerExpression(initial);
    let current: CompoundReference | undefined = match;
    // Inspect the outer use rather than accepting a member name in isolation.
    // Unrelated static namespace exports have their own bindings.
    while (
      ts.isExpression(value.parent) &&
      access(value.parent) &&
      value.parent.expression === value
    ) {
      const selection = value.parent;
      if (memberName(selection) === undefined) return selection;
      const selected = resolve(selection);
      if (current?.namespace && !selected) return;
      current = selected;
      value = outerExpression(selection);
    }
    if (jsxTag(value) || readOnly(value, checker)) return;
    if (confinedStyledMember(value)) return;
    const parent = value.parent;
    // The existing binding resolver can follow a static capture. An unknown
    // field could expose a mutable root through a getter, so refuse its alias.
    if (constant(parent) && parent.initializer === value && current) {
      if (ts.isIdentifier(parent.name)) return;
      if (ts.isObjectBindingPattern(parent.name))
        return parent.name.elements.every((part) => {
          const key = bindingKey(part);
          return (
            !part.dotDotDotToken &&
            !part.initializer &&
            ts.isIdentifier(part.name) &&
            key !== undefined &&
            (current?.namespace || !!resolve(value, [key]))
          );
        })
          ? undefined
          : value;
    }
    if (current && ts.isExportAssignment(parent) && !parent.isExportEquals) return;
    if (current && registryUse(value)) return;
    return value;
  }

  function visit(node: ts.Node) {
    // These declarations are erased or only introduce/forward a binding.
    if (
      ts.isImportDeclaration(node) ||
      ts.isExportDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) ||
      erasedNamespace(node, checker) ||
      (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ImplementsKeyword)
    )
      return;
    if (ts.isImportEqualsDeclaration(node)) {
      // Follow subsequent uses of a static alias. As with a const capture,
      // an unknown property on a compound root can expose that root.
      const alias = internalImport(node);
      if (!alias) return;
      let current = resolve(alias.base);
      for (let i = 1; i <= alias.path.length; i++) {
        const selected = resolve(alias.base, alias.path.slice(0, i));
        if (current && !current.namespace && !selected) {
          for (const component of current.components)
            rememberCompoundCause(unsafe, component, alias.base);
          return;
        }
        current = selected;
      }
      return;
    }
    const copy = copiedType(node);
    if (copy) {
      const retained = resolve(copy, ['type']);
      if (retained)
        for (const component of retained.components) rememberCompoundCause(unsafe, component, copy);
    }
    if (
      (ts.isIdentifier(node) && valueIdentifier(node)) ||
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    ) {
      const match = resolve(node);
      if (match) {
        const reference = unsafeReference(node, match);
        if (reference)
          for (const component of match.components)
            rememberCompoundCause(unsafe, component, reference);
      }
    }
    ts.forEachChild(node, visit);
  }
  for (const source of sources) visit(source);
  return unsafe;
}
