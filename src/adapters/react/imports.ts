import ts from 'typescript';
import { erasedBindingDeclaration } from './identity.js';
import type { Manifest } from '../../core/manifest.js';

export function importOwner(
  specifier: string,
  external: () => string | null,
  local?: () => ts.SourceFile | string | null | undefined,
) {
  const target = specifier.startsWith('#') ? local?.() : undefined;
  return typeof target === 'string' ? target : external();
}

/** Classify uncounted direct imports only. A matching name may be a local path alias. */
export function importHint(
  module: string,
  name: string | undefined,
  manifest: Manifest,
  local?: () => ts.SourceFile | string | null | undefined,
) {
  if (manifest.packages.some((pkg) => module === pkg || module.startsWith(pkg + '/'))) {
    // A local file, a blocked path or a different public entry takes precedence
    // over the written package and its npm alias, just as in the resolver.
    const target = local?.();
    return target !== undefined && target !== module ? 'redirect' : 'listed';
  }
  if (
    name &&
    !module.startsWith('.') &&
    !module.startsWith('/') &&
    manifest.components.some((c) => c.export === name)
  )
    return 'same-name';
}

/** Direct ESM syntax only. Final scoring separately resolves local aliases and re-exports. */
export function importSource(tag: ts.JsxTagNameExpression, checker: ts.TypeChecker) {
  const members: string[] = [];
  let base: ts.Node = tag;
  while (ts.isPropertyAccessExpression(base)) {
    members.unshift(base.name.text);
    base = base.expression;
  }
  if (!ts.isIdentifier(base)) return;
  const declarations = checker
    .getSymbolAtLocation(base)
    ?.declarations?.filter((d) => !erasedBindingDeclaration(d, checker));
  if (declarations?.length !== 1) return;
  const d = declarations[0]!;
  const stmt = ts.findAncestor(d, ts.isImportDeclaration);
  if (
    !stmt ||
    !ts.isStringLiteral(stmt.moduleSpecifier) ||
    stmt.importClause?.isTypeOnly ||
    ts.isTypeOnlyImportOrExportDeclaration(d)
  )
    return;
  if (ts.isImportSpecifier(d)) members.unshift((d.propertyName ?? d.name).text);
  else if (ts.isImportClause(d)) members.unshift('default');
  else if (!ts.isNamespaceImport(d)) return;
  return {
    module: stmt.moduleSpecifier.text,
    name:
      members.length &&
      members[0] !== 'default' &&
      members.every((part) => /^[A-Za-z_$][\w$]*$/.test(part))
        ? members.join('.')
        : undefined,
    exportPath: members.join('.') || '*',
  };
}
