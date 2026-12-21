import { relative, sep } from 'node:path';
import ts from 'typescript';
import {
  bindingResolver,
  registerManifestMappings,
  type ModuleMappings,
  type localModules,
} from './resolve.js';
import { constant, outerExpression, unwrap } from './identity.js';
import type { PackageLookup } from './npm-alias.js';
import { componentSubpath, type Manifest } from '../../core/manifest.js';

type Location = { file: string; line: number; column: number };
type StyleFactory = 'styled-components' | '@emotion/styled';
type StyleForm = 'tagged-template' | 'object-style call';
type Definition = Location & {
  factory: StyleFactory;
  form: StyleForm;
  base: string;
  mapped: boolean;
  callers: Location[];
};

function writtenStyle(argument: ts.Expression) {
  const value = unwrap(argument);
  return (
    ts.isObjectLiteralExpression(value) ||
    ts.isArrowFunction(value) ||
    ts.isFunctionExpression(value)
  );
}

function staticEmotionOptions(argument: ts.Expression) {
  const options = unwrap(argument);
  if (!ts.isObjectLiteralExpression(options)) return false;
  const seen = new Set<string>();
  for (const prop of options.properties) {
    if (
      !ts.isPropertyAssignment(prop) ||
      !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
    )
      return false;
    const name = prop.name.text;
    if (seen.has(name)) return false;
    seen.add(name);
    const value = unwrap(prop.initializer);
    if (name === 'label' || name === 'target') {
      if (!ts.isStringLiteralLike(value)) return false;
    } else if (name === 'shouldForwardProp') {
      if (!ts.isArrowFunction(value) && !ts.isFunctionExpression(value)) return false;
    } else return false;
  }
  return true;
}

// A nested call could be an intermediate value before withComponent,
// another invocation, or an arbitrary transformation of the renderer.
function directObjectStyle(node: ts.CallExpression) {
  const value = outerExpression(node);
  const owner = value.parent;
  if (
    !(constant(owner) && ts.isIdentifier(owner.name) && owner.initializer === value) &&
    !(ts.isExportAssignment(owner) && !owner.isExportEquals && owner.expression === value)
  )
    return undefined;
  if (node.questionDotToken || !node.arguments.length || !node.arguments.every(writtenStyle))
    return undefined;
  const tag = unwrap(node.expression);
  if (
    !ts.isCallExpression(tag) ||
    tag.questionDotToken ||
    !tag.arguments.length ||
    tag.arguments.length > 2
  )
    return undefined;
  if (tag.arguments.length === 2 && !staticEmotionOptions(tag.arguments[1]!)) return undefined;
  return tag;
}

/** A separate lexical inventory of direct styled-component constructions.
 * These constructions, including mapped compound paths, do not imply runtime
 * identity, safe forwarding, or an actual override. No site feeds scoring. */
export function styledWrappers(
  root: string,
  sources: Iterable<ts.SourceFile>,
  manifest: Manifest,
  checker: ts.TypeChecker,
  external: PackageLookup,
  local: ReturnType<typeof localModules>,
): Definition[] {
  const files = [...sources];
  const mappings: ModuleMappings = new Map();
  registerManifestMappings(manifest, (pkg, exported, component) => {
    if (!mappings.has(pkg)) mappings.set(pkg, new Map());
    mappings.get(pkg)!.set(JSON.stringify(exported.split('.')), 'mapped:' + component);
  });
  const base = bindingResolver(checker, mappings, external, local, false, true, {
    externalExport(pkg, path) {
      if (manifest.packages.includes(pkg) || componentSubpath(manifest.packages, pkg))
        return 'outside:' + pkg + ' · ' + path.join('.');
    },
  });
  const factory = bindingResolver(
    checker,
    new Map([
      [
        'styled-components',
        new Map([
          ['["default"]', 'styled-components'],
          ['["styled"]', 'styled-components'],
        ]),
      ],
      ['@emotion/styled', new Map([['["default"]', '@emotion/styled']])],
    ]),
    external,
    local,
    false,
    true,
  );
  const definitions: Definition[] = [];
  const expressions = new Map<ts.Node, string>();
  function location(node: ts.Node): Location {
    const source = node.getSourceFile();
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    return {
      file: relative(root, source.fileName).split(sep).join('/'),
      line: line + 1,
      column: character + 1,
    };
  }
  function addDefinition(node: ts.Node, tag: ts.CallExpression, form: StyleForm) {
    const library = factory(unwrap(tag.expression), [])?.component;
    if (
      library !== '@emotion/styled' &&
      (form !== 'tagged-template' || library !== 'styled-components')
    )
      return;
    const match = base(tag.arguments[0]!, []);
    if (!match) return;
    const mapped = match.component.startsWith('mapped:');
    expressions.set(node, String(definitions.length));
    definitions.push({
      ...location(node),
      factory: library,
      form,
      base: match.component.slice(mapped ? 'mapped:'.length : 'outside:'.length),
      mapped,
      callers: [],
    });
  }
  function construction(node: ts.Node) {
    if (ts.isTaggedTemplateExpression(node)) {
      const tag = unwrap(node.tag);
      if (ts.isCallExpression(tag) && tag.arguments.length === 1)
        addDefinition(node, tag, 'tagged-template');
    } else if (ts.isCallExpression(node)) {
      const tag = directObjectStyle(node);
      if (tag) addDefinition(node, tag, 'object-style call');
    }
    ts.forEachChild(node, construction);
  }
  for (const file of files) construction(file);
  if (!definitions.length) return definitions;
  const wrapper = bindingResolver(checker, new Map(), external, local, false, true, {
    expressions,
  });
  function callers(node: ts.Node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName;
      if (
        ts.isPropertyAccessExpression(tag) ||
        (ts.isIdentifier(tag) && !/^[a-z]/.test(tag.text))
      ) {
        const match = wrapper(tag, []);
        if (match) definitions[Number(match.component)]!.callers.push(location(node));
      }
    }
    ts.forEachChild(node, callers);
  }
  for (const file of files) callers(file);
  return definitions;
}

export function styledSummary(definitions: Definition[]) {
  const groups: [StyleFactory, StyleForm][] = [
    ['styled-components', 'tagged-template'],
    ['@emotion/styled', 'tagged-template'],
    ['@emotion/styled', 'object-style call'],
  ];
  return groups
    .flatMap(([factory, form]) => {
      const group = definitions.filter((d) => d.factory === factory && d.form === form);
      if (!group.length) return [];
      const callers = group.reduce((n, d) => n + d.callers.length, 0);
      const mapped = group.filter((d) => d.mapped).length;
      return [
        group.length +
          ' ' +
          factory +
          ' ' +
          form +
          (group.length === 1 ? ' definition' : ' definitions') +
          ' with a listed-package base (' +
          mapped +
          ' with mapped base paths). ' +
          callers +
          (callers === 1 ? ' linked JSX caller site' : ' linked JSX caller sites') +
          ' outside the score.',
      ];
    })
    .join(' ');
}

export function styledExamples(definitions: Definition[], limit: number) {
  return [...definitions]
    .sort((a, b) => b.callers.length - a.callers.length)
    .slice(0, limit)
    .map(
      (d) =>
        d.file +
        ':' +
        d.line +
        ':' +
        d.column +
        ' (' +
        d.base +
        (d.mapped ? ', mapped base' : ', unmapped base') +
        (d.factory === '@emotion/styled' ? ', @emotion/styled' : '') +
        (d.form === 'object-style call' ? ', object-style call' : '') +
        ', ' +
        d.callers.length +
        (d.callers.length === 1 ? ' caller' : ' callers') +
        ')' +
        (d.callers.length
          ? ' → ' + d.callers[0]!.file + ':' + d.callers[0]!.line + ':' + d.callers[0]!.column
          : ''),
    );
}
