import { parse, type Declaration, type Node } from 'postcss';
import { parse as parseScss } from 'postcss-scss';
import type { StyleValue } from '../../tokens/types.js';
import { customPropertyName } from '../../tokens/values.js';

// PostCSS strips comments from decl.value and normalizes Sass // comments
// to /* ... */ in raws.value.raw. Use the original text for source indexing.
function declarationValue(decl: Declaration, scss: boolean): string {
  const raw = decl.raws.value as { raw: string; scss?: string } | undefined;
  const text = raw?.scss ?? raw?.raw ?? decl.value;
  if (!text.includes('/*') && !(scss && text.includes('//'))) return text.trimEnd();
  // Leave quoted text and URL protocols intact. Keep each UTF-16 offset,
  // including line breaks, so later shorthand values still point to source.
  return text
    .replace(
      /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|url\((?:\\.|[^)\\])*\)|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/gi,
      (part) =>
        part.startsWith('/*') || (scss && part.startsWith('//'))
          ? part.replace(/[^\r\n]/g, ' ')
          : part,
    )
    .trimEnd();
}

// Sass expands font: { size: ... } to font-size. A shorthand with a value
// (font: 16px { weight: ... }) is a nested declaration in postcss-scss.
function propertyName(decl: Declaration): string {
  let property = decl.prop;
  let parent: Node | undefined = decl.parent;
  while (parent) {
    if (
      parent.type === 'rule' &&
      'selector' in parent &&
      typeof parent.selector === 'string' &&
      /^[\w-]+:$/.test(parent.selector)
    ) {
      property = parent.selector.slice(0, -1) + '-' + property;
    } else if (parent.type === 'decl' && 'prop' in parent && typeof parent.prop === 'string') {
      property = parent.prop + '-' + property;
    } else break;
    parent = parent.parent;
  }
  return property;
}

/** Extract declarations from CSS, CSS Modules, SCSS and CSS-in-JS template bodies. */
export function cssStyles(
  text: string,
  context: 'css' | 'scss' | 'styled',
  offset = 0,
  declarations?: Map<string, number>,
): StyleValue[] {
  const scss = context === 'scss';
  const root = (scss ? parseScss : parse)(text, { map: false });
  const styles: StyleValue[] = [];
  root.walkDecls((decl) => {
    if (!decl.source?.start || decl.prop === 'composes') return;
    const parent = decl.parent;
    if (parent?.type === 'rule' && /^:(?:export$|import\()/.test(parent.selector)) return;
    if (declarations) {
      const name =
        scss && /^\$[\w-]+$/.test(decl.prop)
          ? decl.prop
          : customPropertyName(scss ? propertyName(decl) : decl.prop);
      if (name && !declarations.has(name)) declarations.set(name, decl.source.start.line);
    }
    if (decl.variable) return;
    const value = declarationValue(decl, scss);
    if (!value) return;
    const start = decl.source.start.offset + Number(decl.source.input.hasBOM);
    const hack = text[start] === '_' || text[start] === '*' ? 1 : 0;
    const valueStart = start + hack + decl.prop.length + (decl.raws.between?.length ?? 1);
    styles.push({
      property: scss ? propertyName(decl) : decl.prop,
      value,
      offset: offset + valueStart,
      context,
      kind: 'css',
    });
  });
  return styles;
}
