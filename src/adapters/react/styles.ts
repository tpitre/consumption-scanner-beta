import { dirname } from 'node:path';
import parse from 'postcss-value-parser';
import ts from 'typescript';
import { cssStyles } from '../css/styles.js';
import type { StyleValue } from '../../tokens/types.js';
import {
  colorFunction,
  hasOperands,
  isDimensionUnit,
  isTokenProperty,
  paletteName,
  parts,
} from '../../tokens/values.js';
import { localStyle, styleReturns } from './style-object.js';
import { constant, unwrap } from './identity.js';
import { quotedValue } from './quoted-value.js';
import {
  bindingResolver,
  createProgram,
  type localModules,
  type ModuleMappings,
} from './resolve.js';
import type { PackageLookup } from './npm-alias.js';

type Context = StyleValue['context'];
type Scope = Context | 'slotProps' | 'slot';
const breakpoint = /^(?:xs|sm|md|lg|xl)$/;

// Public components with an sx prop in Material/System 9.6, including
// inherited props. Exclude Tooltip, which can just clone a plain child.
// Keep this separate from adoption: a token-only manifest maps no components.
const materialSx = `
  Accordion AccordionActions AccordionDetails AccordionSummary Alert AlertTitle AppBar
  Autocomplete Avatar AvatarGroup Backdrop Badge BottomNavigation BottomNavigationAction
  Box Breadcrumbs Button ButtonBase ButtonGroup Card CardActionArea CardActions CardContent
  CardHeader CardMedia Checkbox Chip CircularProgress Collapse Container Dialog DialogActions
  DialogContent DialogContentText DialogTitle Divider Drawer Fab FilledInput FormControl
  FormControlLabel FormGroup FormHelperText FormLabel Grid Icon IconButton ImageList ImageListItem
  ImageListItemBar Input InputAdornment InputBase InputLabel LinearProgress Link List ListItem
  ListItemAvatar ListItemButton ListItemIcon ListItemSecondaryAction ListItemText ListSubheader
  Menu MenuItem MenuList MobileStepper Modal NativeSelect OutlinedInput Pagination PaginationItem
  Paper Popover Popper Radio RadioGroup Rating ScopedCssBaseline Select Skeleton Slider Snackbar
  SnackbarContent SpeedDial SpeedDialAction SpeedDialIcon Stack Step StepButton StepConnector
  StepContent StepIcon StepLabel Stepper SvgIcon SwipeableDrawer Switch Tab TabScrollButton
  Table TableBody TableCell TableContainer TableFooter TableHead TablePagination TablePaginationActions
  TableRow TableSortLabel Tabs TextField ToggleButton ToggleButtonGroup Toolbar Typography
`
  .trim()
  .split(/\s+/);

export function muiSxTarget(
  checker: ts.TypeChecker,
  listed: string[],
  external: PackageLookup,
  local: ReturnType<typeof localModules>,
) {
  const modules: ModuleMappings = new Map();
  for (const [pkg, names] of [
    ['@mui/material', materialSx],
    ['@mui/system', ['Box', 'Container', 'Grid', 'Stack']],
  ] as const) {
    if (!listed.includes(pkg)) continue;
    const exports = new Map<string, string>();
    modules.set(pkg, exports);
    for (const name of names) {
      exports.set(JSON.stringify([name]), name);
      modules.set(pkg + '/' + name, new Map([['["default"]', name]]));
    }
  }
  if (!modules.size) return;
  const resolve = bindingResolver(checker, modules, external, local, false, true);
  return (tag: ts.JsxTagNameExpression) =>
    !(ts.isIdentifier(tag) && /^[a-z]/.test(tag.text)) && !!resolve(tag, []);
}

function propScope(name: string): Scope | undefined {
  if (name === 'css') return 'cssProp';
  if (name === 'style' || name === 'sx' || name === 'slotProps') return name;
}

type Callback = ts.ArrowFunction | ts.FunctionExpression;

// Only follow helpers imported from styling libraries. The checker also rules
// out aliases shadowed by a local binding with the same name.
function helper(expr: ts.Expression, checker: ts.TypeChecker) {
  const id = ts.isPropertyAccessExpression(expr) ? expr.expression : expr;
  if (!ts.isIdentifier(id)) return;
  const declaration = checker.getSymbolAtLocation(id)?.declarations?.[0];
  if (!declaration || ts.isTypeOnlyImportOrExportDeclaration(declaration)) return;
  let specifier, name;
  if (ts.isNamespaceImport(declaration) && ts.isPropertyAccessExpression(expr)) {
    specifier = declaration.parent.parent.moduleSpecifier;
    name = expr.name.text;
  } else if (ts.isImportSpecifier(declaration) && ts.isIdentifier(expr)) {
    specifier = declaration.parent.parent.parent.moduleSpecifier;
    name = (declaration.propertyName ?? declaration.name).text;
  } else if (ts.isImportClause(declaration) && ts.isIdentifier(expr)) {
    specifier = declaration.parent.moduleSpecifier;
    name = 'default';
  }
  if (!specifier || !ts.isStringLiteral(specifier)) return;
  const lib = specifier.text;
  if (name === 'default') {
    if (lib === 'styled-components' || lib === '@emotion/styled' || lib.endsWith('/styled'))
      name = 'styled';
    if (lib.endsWith('/makeStyles')) name = 'makeStyles';
  }
  if (lib === 'tss-react/mui' || lib === 'tss-react')
    return name === 'makeStyles' ? 'tss' : undefined;
  if (
    !/^(?:styled-components|@emotion\/(?:react|css|core|styled)|(?:@mui\/(?:material|system|styles|joy)|@material-ui\/(?:core|styles))(?:\/styles)?(?:\/(?:styled|makeStyles))?)$/.test(
      lib,
    )
  )
    return;
  if (name === 'emphasize' && /^@(?:mui|material-ui)\//.test(lib)) return name;
  if (name === 'css' || name === 'makeStyles' || name === 'styled') return name;
}

function styleContext(expr: ts.Expression, checker: ts.TypeChecker): Context | undefined {
  const direct = helper(expr, checker);
  if (direct === 'css') return 'styled';
  if (direct === 'makeStyles') return 'makeStyles';
  if (
    ts.isPropertyAccessExpression(expr) &&
    helper(expr.expression, checker) === 'styled' &&
    expr.name.text !== 'withConfig' &&
    expr.name.text !== 'attrs'
  )
    return 'styled';
  if (ts.isCallExpression(expr)) {
    const factory = helper(expr.expression, checker);
    if (factory === 'tss') return 'makeStyles';
    if (factory === 'styled') return 'styled';
    if (
      ts.isPropertyAccessExpression(expr.expression) &&
      ['attrs', 'withConfig'].includes(expr.expression.name.text)
    )
      return styleContext(expr.expression.expression, checker);
  }
}

function number(expr: ts.Expression) {
  if (ts.isNumericLiteral(expr)) return expr.text;
  if (
    ts.isPrefixUnaryExpression(expr) &&
    ts.isNumericLiteral(expr.operand) &&
    (expr.operator === ts.SyntaxKind.MinusToken || expr.operator === ts.SyntaxKind.PlusToken)
  ) {
    return (expr.operator === ts.SyntaxKind.MinusToken ? '-' : '') + expr.operand.text;
  }
}

type ThemeBinding = ts.Identifier | undefined;

function reference(
  expr: ts.Expression,
  theme: ThemeBinding,
  checker: ts.TypeChecker,
  mui = false,
): string | undefined {
  if (ts.isCallExpression(expr)) {
    const [arg] = expr.arguments;
    if (
      ts.isIdentifier(expr.expression) &&
      /^(getToken|token)$/.test(expr.expression.text) &&
      arg &&
      ts.isStringLiteralLike(arg)
    )
      return 'tokens.' + arg.text;
    if ((arg || mui) && reference(expr.expression, theme, checker) === 'theme.spacing') {
      const args = expr.arguments.map((a) => {
        const value = unwrap(a);
        if (mui && ts.isStringLiteralLike(value) && value.text === 'auto') return '"auto"';
        return number(value);
      });
      if (args.every((a) => a !== undefined)) return 'theme.spacing(' + args.join(',') + ')';
    }
    return;
  }
  const path = [];
  while (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
    if (ts.isPropertyAccessExpression(expr)) path.unshift(expr.name.text);
    else {
      const arg = unwrap(expr.argumentExpression);
      if (!ts.isStringLiteralLike(arg) && !ts.isNumericLiteral(arg)) return;
      path.unshift(arg.text);
    }
    expr = unwrap(expr.expression);
  }
  if (!ts.isIdentifier(expr) || !path.length) return;
  // The conventional name is a syntax heuristic. Other names must refer to
  // the callback parameter, even when we followed a const outside its scope.
  if (
    expr.text === 'theme' ||
    (theme &&
      expr.text === theme.text &&
      checker.getSymbolAtLocation(expr)?.valueDeclaration === theme.parent)
  )
    return ['theme', ...path].join('.');
  if (/^(tokens|ds|designSystem)$/.test(expr.text)) return [expr.text, ...path].join('.');
  if (path[0] === 'theme' && path.length > 1) return path.join('.');
}

function callbackTheme(callback: Callback, context: Scope, inherited: ThemeBinding) {
  const param = callback.parameters[0]?.name;
  if (param && ts.isIdentifier(param) && (context === 'sx' || context === 'makeStyles'))
    return param;
  if (param && ts.isObjectBindingPattern(param)) {
    for (const element of param.elements) {
      if (
        ts.isIdentifier(element.name) &&
        (element.propertyName ?? element.name).getText() === 'theme'
      )
        return element.name;
    }
  }
  return inherited;
}

type Hole = { from: number; to: number; expr: ts.Expression };

// Parse before erasing the placeholders. Erasing just the interpolation
// could turn a computed name, dimension or color into a different literal.
function templateParts(
  declaration: StyleValue,
  holes: Hole[],
  inspect: (expr: ts.Expression) => void,
) {
  const { offset, value } = declaration;
  const inside = holes.filter(
    ({ from, to }) => from >= offset && to <= offset + value.length && value[from - offset] === 'x',
  );
  if (!inside.length) return declaration;
  let masked = value;
  function erase(start: number, end: number) {
    masked = masked.slice(0, start) + ' '.repeat(end - start) + masked.slice(end);
  }
  // A partial color cannot be matched as a literal. Keep complete variables
  // even inside arithmetic without treating channel numbers as dimensions.
  function colorOperands(node: parse.FunctionNode) {
    erase(node.sourceIndex, node.sourceIndex + node.value.length + 1);
    for (const child of node.nodes) {
      if (child.type === 'function' && child.value.toLowerCase() === 'var') visit(child);
      else if (child.type === 'function' && !child.unclosed && hasOperands(child.value))
        colorOperands(child);
      else erase(child.sourceIndex, child.sourceEndIndex);
    }
    erase(node.sourceEndIndex - 1, node.sourceEndIndex);
  }
  function visit(node: parse.Node, topLevel = false) {
    const { sourceIndex: start, sourceEndIndex: end } = node;
    const contained = inside.filter(({ from }) => from >= offset + start && from < offset + end);
    if (!contained.length) return;
    if (node.type === 'function' && !node.unclosed) {
      if (hasOperands(node.value)) {
        node.nodes.forEach((child) => visit(child));
        return;
      }
      if (colorFunction.test(node.value)) return colorOperands(node);
      if (node.value.toLowerCase() === 'var') {
        const comma = node.nodes.find((child) => child.type === 'div' && child.value === ',');
        if (
          contained.every(
            ({ from, to }) =>
              (comma && from > offset + comma.sourceIndex) ||
              node.nodes.some(
                (child) =>
                  child.type === 'comment' &&
                  from >= offset + child.sourceIndex &&
                  to <= offset + child.sourceEndIndex,
              ),
          )
        ) {
          // The primary name is static. Fallback expressions never add uses.
          for (const { from, to } of contained) erase(from - offset, to - offset);
          return;
        }
      }
    }
    const first = contained[0]!;
    if (node.type === 'word' && first.from === offset + start) {
      // A single property path can supply a dimension's magnitude. Don't
      // infer values for unit-producing calls or fragments of the number.
      const expr = unwrap(first.expr);
      const suffix = value.slice(first.to - offset, end);
      // Object-based CSS-in-JS declarations can put a static priority marker
      // directly after the interpolation. Only a complete, terminal marker
      // can end a top-level style value. React inline styles cannot set it.
      if (
        topLevel &&
        declaration.context !== 'style' &&
        /^![\t\n\f\r ]*important[\t\n\f\r ]*$/i.test(value.slice(first.to - offset))
      ) {
        inspect(first.expr);
        erase(start, value.length);
        return;
      }
      if (
        !suffix ||
        ((ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) &&
          isDimensionUnit(suffix))
      )
        inspect(first.expr);
    }
    erase(start, end);
  }
  parse(value).nodes.forEach((node) => visit(node, true));
  return { ...declaration, value: masked, interpolated: true };
}

const paintProps = new Set(['color', 'fill', 'stroke', 'stopColor', 'floodColor', 'lightingColor']);

// Observe written paint-like values without interpreting custom component
// props or crediting them as style declarations.
function writtenPaintValue(attr: ts.JsxAttribute, property: string, allowlist: Set<string>) {
  if (!paintProps.has(property) || !attr.initializer) return false;
  const initializer = attr.initializer;
  const expression = ts.isJsxExpression(initializer) ? initializer.expression : initializer;
  if (!expression) return false;
  const literal = unwrap(expression);
  if (!ts.isStringLiteralLike(literal)) return false;
  const raw = ts.isStringLiteral(initializer) ? quotedValue(initializer.text) : literal.text;
  if (raw === undefined) return false;
  const value = raw.trim();
  const [part, ...rest] = parts(
    { property, value, offset: 0, kind: 'string', context: 'style' },
    allowlist,
    false,
  );
  return (
    part?.category === 'color' &&
    !rest.length &&
    part.value === value &&
    (part.literal !== undefined || /^var\(/i.test(value))
  );
}

// Only report explicit layout keys. Broader token category heuristics also
// accept arbitrary prefixes, e.g. widthVariant on a custom component.
function layoutKey(key: string) {
  const name = key.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
  return (
    /^(?:width|height|inlineSize|blockSize|(?:min|max)(?:Width|Height|InlineSize|BlockSize))$/.test(
      name,
    ) ||
    /^(?:margin|padding)(?:Top|Right|Bottom|Left|(?:Block|Inline)(?:Start|End)?)?$/.test(name) ||
    /^(?:gap|rowGap|columnGap|top|right|bottom|left|inset(?:(?:Block|Inline)(?:Start|End)?)?)$/.test(
      name,
    ) ||
    /^border(?:(?:Top|Bottom)(?:Left|Right)|(?:Start|End)(?:Start|End))?Radius$/.test(name)
  );
}

type ConstantRead = (offset: number, property: string, declaration: number) => void;

/** Read only expressions reached through an explicit React style context. */
export function reactStyles(
  source: ts.SourceFile,
  checker?: ts.TypeChecker,
  mui = false,
  allowlist = new Set<string>(),
  onConflict?: (offset: number, uses: string[]) => void,
  onPaint?: (offset: number, property: string) => void,
  paletteTarget?: (tag: ts.JsxTagNameExpression) => boolean,
  declared?: ReadonlySet<string>,
  onConstant?: ConstantRead,
): StyleValue[] {
  const types =
    checker ??
    createProgram(dirname(source.fileName), new Map([[source.fileName, source]])).getTypeChecker();
  const values = new Map<number, StyleValue[]>();
  const visited = new Map<ts.Expression, Set<string>>();

  function add(value: StyleValue) {
    const group = values.get(value.offset);
    if (group) group.push(value);
    else values.set(value.offset, [value]);
  }

  function template(
    node: ts.TemplateLiteral | ts.StringLiteral,
    context: Context,
    property: string,
    theme: ThemeBinding,
  ) {
    const start = node.getStart(source) + 1;
    let text = source.text.slice(start, node.end - 1);
    // Replace a full interpolation with a same-length CSS identifier. This
    // keeps every source coordinate intact, even across multiline callbacks.
    const holes: Hole[] = [];
    if (ts.isTemplateExpression(node)) {
      let cursor = node.head.end - 2;
      for (const span of node.templateSpans) {
        const end = span.literal.getStart(source) + 1;
        const left = text.slice(0, cursor - start);
        const mask = !property && /(?:^|[;{}])\s*$/.test(left) ? ' ' : 'x';
        text = left + mask.repeat(end - cursor) + text.slice(end - start);
        holes.push({ from: cursor, to: end, expr: span.expression });
        cursor = span.literal.end - 2;
      }
    }
    let declarations: StyleValue[];
    if (property) {
      declarations = [{ property, context, value: text, kind: 'string', offset: start }];
    } else {
      try {
        declarations = cssStyles(text, 'styled', start);
      } catch {
        // Dynamic templates can yield incomplete CSS. Never discard unrelated expressions.
        return;
      }
    }
    for (const original of declarations) {
      const declaration = templateParts(original, holes, (expr) =>
        inspect(expr, context, original.property, theme),
      );
      const { value, offset } = declaration;
      if (value.trim()) {
        const at = offset + value.search(/\S/);
        add({ ...declaration, context, offset: at, value: value.trim() });
      }
    }
  }

  function inspect(
    input: ts.Expression,
    context: Scope,
    property = '',
    theme?: ts.Identifier,
    palette: boolean | 'responsive' = false,
  ) {
    const expr = unwrap(input);
    // Follow a shared initializer once per interpretation, including through
    // arrays and spreads. An expression-only guard gives the first caller priority.
    const key = JSON.stringify([context, property, theme?.pos, palette]);
    const seen = visited.get(expr);
    if (seen?.has(key)) return;
    if (seen) seen.add(key);
    else visited.set(expr, new Set([key]));
    const inspectValue = (value: ts.Expression) =>
      inspect(value, context, property, theme, palette);
    if (ts.isConditionalExpression(expr)) {
      inspectValue(expr.whenTrue);
      inspectValue(expr.whenFalse);
    } else if (ts.isBinaryExpression(expr)) {
      const op = expr.operatorToken.kind;
      if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
        inspectValue(expr.left);
        inspectValue(expr.right);
      } else if (op === ts.SyntaxKind.AmpersandAmpersandToken) inspectValue(expr.right);
    } else if (ts.isArrayLiteralExpression(expr)) {
      // Top-level sx lists are styles. Array entries under a property
      // are responsive values, not new style objects.
      if (palette && property)
        expr.elements.forEach((item) => inspect(item, context, property, theme, 'responsive'));
      else expr.elements.forEach(inspectValue);
    } else if (ts.isObjectLiteralExpression(expr)) {
      // System passes through the other keys in a breakpoint object.
      // Do not re-enter an sx selector inside those values. Treat known
      // style properties conservatively even without a standard breakpoint.
      const responsiveObject =
        palette &&
        property &&
        ((/^\w+$/.test(property) && isTokenProperty(property)) ||
          expr.properties.some(
            (entry) =>
              entry.name &&
              !ts.isComputedPropertyName(entry.name) &&
              breakpoint.test(entry.name.text),
          ));
      const nested = palette === true && !responsiveObject;
      for (const entry of expr.properties) {
        if (ts.isSpreadAssignment(entry)) inspect(entry.expression, context, '', theme, nested);
        if (!ts.isPropertyAssignment(entry)) continue;
        const key = ts.isComputedPropertyName(entry.name) ? '' : entry.name.text;
        if (context === 'slotProps' || context === 'slot') {
          // A slot is a props bag. Read only its explicit style inputs, never arbitrary slot data.
          const scope = context === 'slotProps' ? 'slot' : propScope(key);
          if (scope) inspect(entry.initializer, scope, '', theme);
          continue;
        }
        // As in stylesheets, a custom property defines a value. Its name
        // (for example --label-color) does not tell us how it will be used.
        if (key.startsWith('--')) continue;
        const responsive = context === 'sx' && property && breakpoint.test(key);
        inspect(
          entry.initializer,
          context,
          responsive ? property : key,
          theme,
          responsive && palette === true ? 'responsive' : nested,
        );
      }
    } else if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
      const alias = callbackTheme(expr, context, theme);
      for (const result of styleReturns(expr)) inspect(result, context, property, alias, palette);
    } else if (ts.isIdentifier(expr) || (!property && ts.isPropertyAccessExpression(expr))) {
      const local = localStyle(expr, types);
      if (local) inspectValue(local.value);
    } else if (context === 'slotProps' || context === 'slot') {
      return;
    } else if (ts.isTemplateExpression(expr) || ts.isStringLiteralLike(expr)) {
      if (property && ts.isStringLiteralLike(expr)) {
        const offset = expr.getStart(source) + 1;
        const implicitPalette = palette ? paletteName(property, expr.text, declared) : undefined;
        add({
          property,
          context,
          kind: 'string',
          value: expr.text,
          offset,
          ...(implicitPalette ? { implicitPalette } : {}),
        });
      } else if (property || context === 'cssProp' || context === 'styled' || context === 'style') {
        template(expr, context, property, theme);
      }
    } else if (property) {
      // MUI helpers accept non-style inputs such as opacity coefficients and
      // the name of the transitioning property. Only follow known token slots.
      if (ts.isCallExpression(expr)) {
        const [color, options] = expr.arguments;
        if (helper(expr.expression, types) === 'emphasize' && color) {
          if (reference(unwrap(color), theme, types)) inspectValue(color);
          return;
        }
        if (reference(expr.expression, theme, types) === 'theme.transitions.create' && options) {
          const settings = unwrap(options);
          if (ts.isObjectLiteralExpression(settings)) {
            for (const field of settings.properties) {
              if (!ts.isPropertyAssignment(field) || ts.isComputedPropertyName(field.name))
                continue;
              const key = field.name.text;
              if (
                (key === 'duration' || key === 'delay') &&
                reference(unwrap(field.initializer), theme, types)
              ) {
                inspect(
                  field.initializer,
                  context,
                  key === 'duration' ? 'transitionDuration' : 'transitionDelay',
                  theme,
                );
              }
            }
          }
          return;
        }
      }
      const num = number(expr);
      const value = num ?? reference(expr, theme, types, mui);
      if (value !== undefined) {
        const offset = expr.getStart(source);
        const spacing =
          ts.isCallExpression(expr) && value.startsWith('theme.spacing(')
            ? { argumentOffsets: expr.arguments.map((arg) => arg.getStart(source)) }
            : {};
        add({
          ...spacing,
          property,
          context,
          value,
          offset,
          kind: num === undefined ? 'reference' : 'number',
        });
      }
    }
  }

  // A number used by a layout may also feed arithmetic elsewhere. Surface
  // the written read, never treat its initializer as a scored style site.
  const reads: Parameters<ConstantRead>[] = [];
  function layoutReads(object: ts.ObjectLiteralExpression, context: 'style' | 'sx' | 'cssProp') {
    for (const field of object.properties) {
      if (
        (!ts.isPropertyAssignment(field) && !ts.isShorthandPropertyAssignment(field)) ||
        ts.isComputedPropertyName(field.name) ||
        !layoutKey(field.name.text)
      )
        continue;
      const read = ts.isPropertyAssignment(field) ? unwrap(field.initializer) : field.name;
      if (!ts.isIdentifier(read)) continue;
      const symbol = ts.isShorthandPropertyAssignment(field)
        ? types.getShorthandAssignmentValueSymbol(field)
        : types.getSymbolAtLocation(read);
      const binding = symbol?.valueDeclaration;
      if (
        !binding ||
        !constant(binding) ||
        !ts.isIdentifier(binding.name) ||
        binding.getSourceFile() !== source ||
        binding.end > read.getStart(source) ||
        // AwaitUsing also sets the Const bit. A declaration can be erased.
        (binding.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const ||
        ts.getCombinedModifierFlags(binding) & ts.ModifierFlags.Ambient ||
        ts.findAncestor(binding, ts.isModuleDeclaration)
      )
        continue;
      const init = unwrap(binding.initializer);
      const text = ts.isStringLiteralLike(init);
      const value = text ? init.text : number(init);
      if (value === undefined || (!text && !Number.isFinite(Number(value)))) continue;
      const property = field.name.text;
      const style: StyleValue = {
        context,
        property,
        value,
        offset: 0,
        kind: text ? 'string' : 'number',
      };
      if (!parts(style, allowlist, mui).length) continue;
      const prop = context === 'cssProp' ? 'css' : context;
      reads.push([read.getStart(source), prop + '.' + property, binding.name.getStart(source)]);
    }
  }

  function visit(node: ts.Node) {
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name)) {
      const scope = propScope(node.name.text);
      if (scope) {
        const attr = node.initializer;
        const value = attr && ts.isJsxExpression(attr) ? attr.expression : attr;
        if (value) {
          if (onConstant && (scope === 'style' || scope === 'sx' || scope === 'cssProp')) {
            const object = unwrap(value);
            if (ts.isObjectLiteralExpression(object)) layoutReads(object, scope);
          }
          const palette = scope === 'sx' && paletteTarget?.(node.parent.parent.tagName);
          inspect(value, scope, '', undefined, palette);
        }
      } else if (onPaint && writtenPaintValue(node, node.name.text, allowlist)) {
        onPaint(node.getStart(source), node.name.text);
      }
    } else if (ts.isTaggedTemplateExpression(node)) {
      const context = styleContext(node.tag, types);
      if (context) inspect(node.template, context);
    } else if (ts.isCallExpression(node)) {
      const context = styleContext(node.expression, types);
      if (context) {
        const args = context === 'makeStyles' ? node.arguments.slice(0, 1) : node.arguments;
        for (const arg of args) inspect(arg, context);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  // A spread can contain another JSX element between two outer fields.
  if (onConstant) for (const read of reads.sort((a, b) => a[0] - b[0])) onConstant(...read);
  const result: StyleValue[] = [];
  // The bounded warning examples and the scored values both follow source order.
  for (const offset of [...values.keys()].sort((a, b) => a - b)) {
    const group = values.get(offset)!;
    if (group.length > 1) {
      // Compare the parsed units and references, not just their spelling.
      // For example, 0.5 can mean 50% in sx and 0.5px in style.
      const interpretations = group.map((style) => parts(style, allowlist, mui));
      if (interpretations.every((items) => !items.length)) continue;
      const signatures = interpretations.map((items, i) =>
        JSON.stringify([group[i]!.property, items]),
      );
      if (new Set(signatures).size > 1) {
        const uses = group.map(
          (v) => v.context + '.' + v.property + (v.implicitPalette ? ' (MUI palette)' : ''),
        );
        onConflict?.(group[0]!.offset, [...new Set(uses)].sort());
        continue;
      }
      group.sort((a, b) => (a.context < b.context ? -1 : a.context > b.context ? 1 : 0));
    }
    result.push(group[0]!);
  }
  return result;
}
