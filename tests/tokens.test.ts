import {
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Script } from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { successfulNode } from './cli-process.js';
import { z } from 'zod';
import { manifestSchema, readManifest, type TokenOptions } from '../src/core/manifest.js';
import { anyReportSchema, reportV2Schema } from '../src/core/report.js';
import { scan, scanWithScope } from '../src/scan.js';
import { renderReview } from '../src/reporters/review.js';
import { renderTerminal } from '../src/reporters/terminal.js';

const projects: string[] = [];
function project(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'scanner-tokens-'));
  projects.push(dir);
  for (const [path, text] of Object.entries(files)) {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return dir;
}
afterEach(() => {
  for (const dir of projects.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const acme = readManifest('fixtures/acme.json');
function measure(files: Record<string, string>, tokens: TokenOptions = {}, mui = false) {
  const root = project(files);
  const manifest = mui ? readManifest('manifests/mui.json') : acme;
  return reportV2Schema.parse(scan(root, { ...manifest, tokens }, 1, root));
}

describe('local style array evidence', () => {
  const retained = 'const s=[{}];const v=<Host items={s}/>;const p=v.props;';
  const bag = 'const b={main:[false],other:[],count:1};';
  it.each([
    ['empty', 'const s=[];', 's', null, 0],
    ['false only', 'const s=[false];', 's', null, 0],
    ['empty object', 'const s=[{}];', 's', null, 0],
    ['empty push', 'const s=[];s.push({padding:"16px"});', 's', 'medium', 0],
    ['false push', 'const s=[false];s.push({padding:"16px"});', 's', 'medium', 0],
    ['nested write', 'const s=[{}];s[0].padding="16px";', 's', 'medium', 0],
    ['index write', 'const s=[false];s[0]={padding:"16px"};', 's', 'medium', 0],
    ['literal', 'const s=[{padding:"16px"}];', 's', 'high', 1],
    ['literal with other reads', 'const s=[{padding:"16px"}];void s.length;', 's', 'high', 1],
    ['erased type', 'const s=[false,[null,{},undefined]];type S=typeof s;', '(s as S)', null, 0],
    ['member', 'const s={a:[false],b:{padding:"16px"}};', 's.a', null, 0],
    ['member push', 'const s={a:[false]};s.a.push({padding:"16px"});', 's.a', 'medium', 0],
    ['alias write', 'const s=[{}];const [a]=s;a.padding="16px";', 's', 'medium', 0],
    [
      'retained prop',
      'const s=[false];const v=<Host x={s}/>;v.props.x.push({padding:"16px"});',
      's',
      'medium',
      0,
    ],
    ['unrelated write', 'const s=[{}];{const s=[{}];s[0].padding="16px";}', 's', null, 0],
    ['size', 'const s=[false];const n=s.length;', 's', null, 0],
    ['size of empty', 'const s=[];const n=s.length;', 's', null, 0],
    ['size through alias', 'const s=[false];const a=s;const n=a.length;', 's', null, 0],
    ['same size in JSX', 'const s=[false];const v=<Host n={s.length}/>;', 's', null, 0],
    ['size comparison', 'const s=[];if (s["length"]===0) use(1);', 's', null, 0],
    ['destructured size', 'const s=[false];const {length:n}=s;', 's', null, 0],
    ['primitive read', 'const s=[false];const first=s[0];', 's', null, 0],
    ['primitive read then replace', 'const s=[false];const first=s[0];s[0]=x;', 's', 'medium', 0],
    ['aliased primitive read', 'const s=[false];const a=s;const [first]=a;', 's', null, 0],
    ['exported by callback', 'const s=[false];const get=()=>s;', 's', 'medium', 0],
    ['size assigned', 'const s=[];s.length=3;', 's', 'medium', 0],
    ['size increment', 'const s=[];s.length++;', 's', 'medium', 0],
    ['size pattern target', 'const s=[];[s.length]=[2];', 's', 'medium', 0],
    ['size plus alias write', 'const s=[];const a=s;const n=a.length;a.push(x);', 's', 'medium', 0],
    ['scalar sibling', bag + 'const n=b.count;', 'b.main', null, 0],
    ['assigned method', bag + 'b.count=write;b.count();', 'b.main', 'medium', 0],
    ['method reference', 'const b={main:[],run:write};b.run();', 'b.main', 'medium', 0],
    ['shared after assignment', bag + 'b.other=b.main;b.other.push(x);', 'b.main', 'medium', 0],
    [
      'destructured size and mutation',
      bag + 'const {main:a}=b;const n=a.length;a.push(x);',
      'b.main',
      'medium',
      0,
    ],
    ['double alias', bag + 'const a=b;const {main:m}=a;const n=m.length;', 'b.main', null, 0],
    [
      'retained attribute named props',
      'const s=[];const a=<Host props={s}/>;mutate(a.props);',
      's',
      'medium',
      0,
    ],
    ['sibling array', bag + 'b.other.push({padding:12});', 'b.main', null, 0],
    ['selected array', bag + 'b.other.push({padding:12});', 'b.other', 'medium', 0],
    ['selected alias', bag + 'const a=b.main;a.push(x);', 'b.main', 'medium', 0],
    ['member replaced', bag + 'b.main=[x];', 'b.main', 'medium', 0],
    ['unknown member', bag + 'b[key].push(x);', 'b.main', 'medium', 0],
    [
      'getter',
      'const b={main:[], get run(){this.main.push(x)}};void b.run;',
      'b.main',
      'medium',
      0,
    ],
    ['method', 'const b={main:[], run(){this.main.push(x)}};b.run();', 'b.main', 'medium', 0],
    ['retained method', retained + 'p.items.push({padding:12});', 's', 'medium', 0],
    ['retained nested write', retained + 'v.props.items[0].padding=12;', 's', 'medium', 0],
    [
      'retained member',
      bag + 'const v=<Host items={b.main}/>;v.props.items.push(x);',
      'b.main',
      'medium',
      0,
    ],
    [
      'retained sibling',
      bag + 'const v=<Host items={b.other}/>;v.props.items.push(x);',
      'b.main',
      null,
      0,
    ],
    [
      'retained holder',
      bag + 'const v=<Host box={b}/>;v.props.box.main=[x];',
      'b.main',
      'medium',
      0,
    ],
    ['retained read', retained + 'const n=p.items.length;', 's', null, 0],
    ['retained rest', retained + 'const {...rest}=p;rest.items.push(x);', 's', 'medium', 0],
    [
      'later spread has no key',
      'const s=[];const v=<Host items={s} {...{y:1}}/>;v.props.items.push(x);',
      's',
      'medium',
      0,
    ],
    ['type-only alias', 'const s=[];const alias=s;type T=typeof alias;', 's', null, 0],
    ['property destination', 'const s=[];({size:s.length}={size:2});', 's', 'medium', 0],
    ['replaced prop', retained + 'const q={...p};q.items=[x];', 's', null, 0],
    [
      'retained shallow copy',
      retained + 'const q={...p};q.items[0].color="red";',
      's',
      'medium',
      0,
    ],
    [
      'overwritten prop',
      'const s=[];const v=<Host items={s} {...{items:[]}}/>;v.props.items.push(x);',
      's',
      null,
      0,
    ],
    ['destructured prop', retained + 'const {items}=p;items.push(x);', 's', 'medium', 0],
    ['passed on', retained + 'mutate(p.items);', 's', 'medium', 0],
    ['indirect prop read', retained + 'const {items}=p;const n=items.length;', 's', null, 0],
    ['indirect prop alias', retained + 'const a=p.items;a[0].padding=12;', 's', 'medium', 0],
    [
      'nested arrays',
      'const s=[[{}]];const v=<Host x={s}/>;v.props.x[0][0].p=1;',
      's',
      'medium',
      0,
    ],
    ['simple copy', 'const s=[false];const copy=[...s];copy.push(x);', 's', null, 0],
    ['nested copy', 'const s=[{}];const copy=[...s];copy[0].padding=12;', 's', 'medium', 0],
    ['item copy', 'const s=[{}];const draft={...s[0]};draft.padding=12;', 's', null, 0],
    ['item alias', 'const s=[{}];const draft=s[0];draft.padding=12;', 's', 'medium', 0],
    ['destructured item copy', 'const s=[{}];const [a]=s;const b={...a};b.p=1;', 's', null, 0],
    ['destructured argument', 'const s=[{}];const [a]=s;mutate(a);', 's', 'medium', 0],
    ['slot membership', 'const s=[{}];const found=0 in s;', 's', null, 0],
    ['member check', 'const s=[{}];const found="padding" in s[0];', 's', null, 0],
    ['member check and write', 'const s=[{}];if(!("p" in s[0]))s[0].p=2;', 's', 'medium', 0],
    ['empty object length written', 'const s=[{}];s[0].length=1;', 's', 'medium', 0],
    [
      'nested destructured item',
      'const s=[[{}]];const [[a]]=s;const b={...a};b.p=1;',
      's',
      null,
      0,
    ],
    ['nested alias write', 'const s=[[{}]];const [[a]]=s;a.p=1;', 's', 'medium', 0],
    ['copied array slot replaced', 'const s=[{}];const b=[...s];b[0]=x;', 's', null, 0],
    ['copied array member write', 'const s=[{}];const b=[...s];b[0].p=1;', 's', 'medium', 0],
    ['copied array with prefix', 'const s=[{}];const b=[false,...s];b[1].p=1;', 's', 'medium', 0],
    ['computed size', 'const s=[];const k="length" as const;const n=s[k];', 's', null, 0],
    ['computed size written', 'const s=[];const k="length";s[k]=3;', 's', 'medium', 0],
    ['mutable key', 'const s=[];let key="length";key="push";s[key](x);', 's', 'medium', 0],
    ['computed slot copy', 'const s=[{}];const i=0;const a={...s[i]};a.p=1;', 's', null, 0],
    ['computed slot write', 'const s=[{}];const i=0;s[i].p=1;', 's', 'medium', 0],
    [
      'nested props pattern',
      retained + 'const {props:{items:list}}=v;void list.length;',
      's',
      null,
      0,
    ],
    [
      'nested props pattern write',
      retained + 'const {props:{items:list}}=v;list.push(x);',
      's',
      'medium',
      0,
    ],
    ['JSX in map', retained + 'const m={view:v};m.view.props.items.push(x);', 's', 'medium', 0],
    ['JSX map read', retained + 'const m={view:v};void m.view.props.items.length;', 's', null, 0],
    ['JSX shorthand', retained + 'const m={v};m.v.props.items[0].p=1;', 's', 'medium', 0],
    [
      'JSX list read',
      retained + 'const panels=[v];void panels[0].props.items.length;',
      's',
      null,
      0,
    ],
    [
      'JSX list write',
      retained + 'const panels=[v];panels[0].props.items[0].p=1;',
      's',
      'medium',
      0,
    ],
    [
      'JSX list destructured',
      retained + 'const [panel]=[v];panel.props.items.push(x);',
      's',
      'medium',
      0,
    ],
    [
      'JSX list of objects',
      retained + 'const m=[{view:v}];m[0].view.props.items.push(x);',
      's',
      'medium',
      0,
    ],
    [
      'JSX list sibling',
      retained + 'const m=[v,<Host items={[]}/>];m[1].props.items.push(x);',
      's',
      null,
      0,
    ],
    [
      'JSX child',
      retained + 'const m=<Host>{v}</Host>;m.props.children.props.items.push(x);',
      's',
      'medium',
      0,
    ],
    [
      'JSX child read',
      retained + 'const m=<Host>{v}</Host>;void m.props.children.props.items.length;',
      's',
      null,
      0,
    ],
    [
      'JSX children',
      retained + 'const m=<Host><Other/>{v}</Host>;m.props.children[1].props.items.push(x);',
      's',
      'medium',
      0,
    ],
    ['render JSX collection', retained + 'const views=[v];render(views);', 's', null, 0],
    [
      'literal bag read',
      'const s=[];const options={items:s};void options.items.length;',
      's',
      null,
      0,
    ],
    [
      'literal bag write',
      'const s=[];const options={items:s};options.items.push(x);',
      's',
      'medium',
      0,
    ],
    [
      'spread props read',
      'const s=[];const opts={items:s};const v=<Host {...opts}/>;void v.props.items.length;',
      's',
      null,
      0,
    ],
    [
      'spread props write',
      'const s=[];const opts={items:s};const v=<Host {...opts}/>;v.props.items.push(x);',
      's',
      'medium',
      0,
    ],
    ['unknown property escape', 'const s=[{}];const tmp={...s[unknown]};', 's', 'medium', 0],
    [
      'copying empty nested array as object',
      'const s=[[{}]];const b={...s[0]};b[0].p=1;',
      's',
      'medium',
      0,
    ],
    [
      'mutable container method',
      'const s=[];const o={list:s,write(){this.list.push(x)}};o.write();',
      's',
      'medium',
      0,
    ],
    ['wrapper replacement', retained + 'const c={...p};c.items=[];', 's', null, 0],
    ['destructured rest escapes', 'const s=[{}];const [...copy]=s;copy[0].p=1;', 's', 'medium', 0],
    [
      'conditional JSX retained',
      'const s=[];const v=active?<Host items={s}/>:null;v?.props.items.push(x);',
      's',
      'medium',
      0,
    ],
    [
      'conditional JSX read',
      'const s=[];const v=active?<Host items={s}/>:null;void v?.props.items.length;',
      's',
      null,
      0,
    ],
    [
      'logical JSX retained',
      'const s=[];const v=active&&<Host items={s}/>;if(v)v.props.items.push(x);',
      's',
      'medium',
      0,
    ],
    ['logical test only', 'const s=[];const v=s&&[];v.push(x);', 's', null, 0],
    [
      'custom iterator escape',
      'const s=[];const o={items:s,*[Symbol.iterator](){yield this.items}};const [a]=o;a.push(x);',
      's',
      'medium',
      0,
    ],
    [
      'setter mutates array',
      'const s=[];const o={items:s,set value(x){this.items.push(x)}};o.value=x;',
      's',
      'medium',
      0,
    ],
    [
      'plain object sibling assignment',
      'const s=[];const o={items:s,value:null};o.value=x;',
      's',
      null,
      0,
    ],
    ['unknown argument', 'const s=[];mutate(s);', 's', 'medium', 0],
    ['shorthand escape', 'const s=[];mutate({s});', 's', 'medium', 0],
    ['global undefined', '', 'undefined', null, 0],
    ['scalar const', 'const missing=undefined;', 'missing', null, 0],
    ['scalar member', 'const cfg={sx:undefined};', 'cfg.sx', null, 0],
    ['nested null', 'const cfg={mobile:{sx:null}};', 'cfg.mobile.sx', null, 0],
    ['disabled member', 'const cfg={sx:false};', 'cfg.sx', null, 0],
    ['blank member', 'const cfg={sx:" "};', 'cfg.sx', null, 0],
    ['void member', 'const cfg={sx:void 0};', 'cfg.sx', null, 0],
    ['erased member', 'const cfg={sx:undefined as undefined};', '(cfg.sx as undefined)', null, 0],
    ['shadowed member', 'const undefined={};const cfg={sx:undefined};', 'cfg.sx', 'medium', 0],
    ['mutated member', 'const cfg={sx:null};cfg.sx=custom;', 'cfg.sx', 'medium', 0],
    ['mutated alias', 'const cfg={sx:null};const a=cfg;a.sx=custom;', 'cfg.sx', 'medium', 0],
    ['getter member', 'const cfg={get sx(){return null}};', 'cfg.sx', 'medium', 0],
    ['later spread', 'const cfg={sx:null,...props};', 'cfg.sx', 'medium', 0],
    ['computed access', 'const cfg={sx:null};const k="sx";', 'cfg[k]', 'medium', 0],
    ['nonempty scalar', 'const cfg={sx:"inherit"};', 'cfg.sx', 'medium', 0],
    ['prototype setter', 'const cfg={__proto__:false};', 'cfg.__proto__', 'medium', 0],
    ['copied scalar', 'const s={sx:null};const v=<Host a {...s}/>;', 's.sx', null, 0],
    [
      'spread getter mutates scalar',
      'const s={sx:null,get a(){this.sx=custom}};const v=<Host b {...s}/>;',
      's.sx',
      'medium',
      0,
    ],
    [
      'nested spread escapes',
      'const s={child:{sx:null}};const v=<Host a {...s}/>;v.props.child.sx=custom;',
      's.child.sx',
      'medium',
      0,
    ],
    [
      'single spread may retain props',
      'const s={sx:null};const v=<Host {...s}/>;v.props.sx=custom;',
      's.sx',
      'medium',
      0,
    ],
    [
      'copied then written',
      'const s={sx:null};const v=<Host b {...s}/>;s.sx=custom;',
      's.sx',
      'medium',
      0,
    ],
    [
      'nested getter write',
      'const s={mobile:{sx:null,get before(){this.sx=custom;return 1}}};const v=<Host a={s.mobile.before}/>;',
      's.mobile.sx',
      'medium',
      0,
    ],
    [
      'nested prop write',
      'const s={mobile:{sx:null}};const h=<Host x={s.mobile}/>;h.props.x.sx=custom;',
      's.mobile.sx',
      'medium',
      0,
    ],
    [
      'element array write',
      'const s={sx:null};const h=[<Host x={s}/>];h[0].props.x.sx=custom;',
      's.sx',
      'medium',
      0,
    ],
    [
      'second element write',
      'const s={sx:null};const h=<Host x={s}/>;const r=<Host z={h.props.x}/>;r.props.z.sx=custom;',
      's.sx',
      'medium',
      0,
    ],
    [
      'destructured owner write',
      'const s={sx:null};const h=<Host x={s}/>;const {x}=h.props;((o)=>o.sx=custom)(x);',
      's.sx',
      'medium',
      0,
    ],
    [
      'spread props write',
      'const s={sx:null};const h=<Host x={s}/>;const r={b:1,...h.props};r.x.sx=custom;',
      's.sx',
      'medium',
      0,
    ],
    [
      'direct retained write',
      'const s={sx:null};const h=<Host x={s}/>;h.props.x.sx=custom;',
      's.sx',
      'medium',
      0,
    ],
    [
      'retained alias write',
      'const s={sx:null};const h=<Host x={s}/>;const r=h.props.x;r.sx=custom;',
      's.sx',
      'medium',
      0,
    ],
    [
      'same nested scalar twice',
      'const s={mobile:{sx:null}};const h=<Host x={(s.mobile).sx}/>;',
      's.mobile.sx',
      null,
      0,
    ],
    [
      'replaced primitive copy',
      'const s={sx:null};const h=<Host x={s.sx}/>;h.props.x=custom;',
      's.sx',
      null,
      0,
    ],
    [
      'spread next to key',
      'const s={sx:null};const h=<Host key="x" {...s}/>;',
      's.sx',
      'medium',
      0,
    ],
    ['type-only name', 'type undefined = string;', '[undefined]', null, 0],
    ['void expression', 'const s=[void 0];', 's', null, 0],
    ['shadowed undefined', 'const undefined={padding:"16px"};', 'undefined', 'high', 1],
    [
      'shadowed array item',
      'const undefined={padding:"16px"};const s=[undefined];s.push(false);',
      's',
      'medium',
      1,
    ],
  ] as const)(
    'distinguishes emptiness from uncertainty for %s',
    (_, setup, value, severity, hardcoded) => {
      const root = project({
        'App.tsx': [
          'import {Button} from "@mui/material";',
          'function View(){' + setup,
          'return <Button sx={' + value + '}/>;}',
        ].join('\n'),
      });
      const config = { ...readManifest('manifests/mui.json'), tokens: {} };
      const { report, inventory } = scanWithScope(root, config, 1, root, true);
      expect(report.coverage).toMatchObject({ parsedFiles: 1, eligibleFiles: 1 });
      expect(reportV2Schema.parse(report).tokens.totals).toMatchObject({ hardcoded, tokenized: 0 });
      expect(report.findings).toMatchObject(
        severity ? [{ kind: 'override', severity, overrides: [{ prop: 'sx', severity }] }] : [],
      );
      expect(report.totals).toMatchObject({
        dsInstances: 1,
        rawEquivalents: 0,
        meaningfulOverrides: severity ? 1 : 0,
        overrideRate: { value: severity ? 0 : 1 },
      });
      expect(inventory?.sites).toMatchObject([
        {
          file: 'App.tsx',
          line: 3,
          kind: 'ds',
          component: 'Button',
          findingNumber: severity ? 1 : null,
        },
      ]);
    },
  );
});

describe('measurement with a token catalog', () => {
  it('keeps pass-through responsive objects separate from nested sx selectors', () => {
    const report = measure(
      {
        'catalog.json': JSON.stringify({ 'palette.faint.main': '#171830' }),
        'View.tsx': [
          "import { Box } from '@mui/material';",
          '<Box sx={{',
          ' color: { xs: "faint.main", backgroundColor: "faint.main" },',
          ' "&:hover": { xs: {color: "faint.main"} },',
          ' "&:focus": { color: ["faint.main", "faint.main"] },',
          ' margin: { color: "faint.main" },',
          ' "& div": { borderColor: {md: "faint.main"} },',
          '}}/>;',
        ].join('\n'),
      },
      { source: 'catalog.json' },
      true,
    );
    expect(report.tokens.references.map((r) => [r.line, r.property])).toEqual([
      [3, 'color'],
      [5, 'color'],
      [5, 'color'],
      [7, 'borderColor'],
    ]);
  });

  it('reconciles MUI object-template priority references, including an absent catalog name', () => {
    const report = measure(
      {
        'ui.tsx': [
          "import {Alert, styled} from '@mui/material';",
          'const StyledAlert = styled(Alert)(({theme}) => ({',
          '  backgroundColor: `${theme.palette.neutral.container}!important`,',
          '  color: `${theme.palette.text.primary}!important`,',
          '  borderColor: `${theme.palette.neutral.missing}!important`,',
          '  outlineColor: `${theme.palette.neutral.container}88!important`,',
          '  padding: theme.spacing(2),',
          '}));',
          '<StyledAlert sx={(theme) => ({color: `${theme.palette.text.primary}!important`})} />;',
        ].join('\n'),
        'tokens.json': JSON.stringify({
          palette: { neutral: { container: '#fff' }, text: { primary: '#222' } },
          spacing: { 2: '16px' },
        }),
      },
      { source: 'tokens.json' },
      true,
    ).tokens;
    expect(report.totals).toMatchObject({ tokenized: 4, hardcoded: 0, ghosts: 1 });
    expect(
      report.references.map(({ line, column, property, token, verified }) => ({
        line,
        column,
        property,
        token,
        verified,
      })),
    ).toEqual([
      {
        line: 3,
        column: 23,
        property: 'backgroundColor',
        token: 'palette.neutral.container',
        verified: true,
      },
      { line: 4, column: 13, property: 'color', token: 'palette.text.primary', verified: true },
      { line: 7, column: 26, property: 'padding', token: 'spacing.2', verified: true },
      { line: 9, column: 41, property: 'color', token: 'palette.text.primary', verified: true },
    ]);
    expect(report.findings).toMatchObject([
      {
        line: 5,
        column: 19,
        property: 'borderColor',
        token: 'palette.neutral.missing',
        kind: 'ghost',
      },
    ]);
  });

  it('distinguishes source-local and unresolved catalog references without crediting either', () => {
    const report = measure(
      {
        'catalog.css': [
          ':root { --ds-known: #124578; --ds-alias: var(--ds-base, #fff);',
          '--ds-cycle-a: var(--ds-cycle-b); --ds-cycle-b: var(--ds-cycle-a);',
          '--ds-mode: var(--ds-missing-light); }',
          '.dark { --ds-mode: var(--ds-missing-dark); }',
        ].join('\n'),
        'app.css': [
          ':root { --ds-local: 24px; }',
          '.other { --ds-local: 12px; --ds-alias: red; }',
          '/* --ds-comment: red; */',
          '.box { height: var(--ds-local); color: var(--ds-alias); }',
          '.box { color: var(--ds-cycle-a); background: var(--ds-mode); }',
          '.other { color: var(--ds-known); background: var(--ds-comment); }',
          '.box { color: var(--ds-external); background: var(--ds-ignored); }',
          '.box { color: var(--ds-failed); background: var(--other); }',
          '.box { color: var(--ds-Local); width: 20px; }',
        ].join('\n'),
        'other.css': ':root { --ds-external: red; }',
        'broken.css': ':root { --ds-failed: red;',
        'ignored.css': ':root { --ds-ignored: red; }',
        '.dsconsumeignore': 'ignored.css\n',
      },
      { source: 'catalog.css' },
    );
    const t = report.tokens;
    expect(t.stylesheets).toMatchObject({ eligibleFiles: 3, parsedFiles: 2 });
    expect(t.totals).toMatchObject({
      tokenized: 1,
      hardcoded: 1,
      ghosts: 9,
      unverified: 1,
      tokenUsage: { value: 0.5, reason: null },
    });
    const terminal = renderTerminal(report, 20);
    expect(terminal).toContain('9 unresolved catalog');
    expect(terminal).toContain('Unresolved catalog references may be local variables');
    expect(terminal).toContain('Check the effective selector and cascade');
    const ghosts = Object.fromEntries(
      t.findings
        .filter((finding) => finding.kind === 'ghost')
        .map((finding) => [finding.token, finding.suggestion]),
    );
    expect(ghosts['--ds-local']).toContain('declared in this stylesheet at line 1');
    expect(ghosts['--ds-local']).toContain('Check the effective selector and cascade');
    for (const name of ['--ds-alias', '--ds-cycle-a', '--ds-mode']) {
      expect(ghosts[name]).toContain('declared in the supplied catalog');
      expect(ghosts[name]).toContain('alias targets');
    }
    expect(ghosts['--ds-alias']).toContain('also declared in this stylesheet at line 2');
    for (const name of [
      '--ds-comment',
      '--ds-external',
      '--ds-ignored',
      '--ds-failed',
      '--ds-Local',
    ]) {
      expect(ghosts[name]).toBe(
        'Check whether ' +
          name +
          ' is a catalog gap, an intentional local reference or a typo before replacing it.',
      );
    }
    expect(t.references.map((reference) => [reference.token, reference.verified])).toEqual([
      ['--ds-known', true],
      ['--other', false],
    ]);
  });

  it('recognizes a declared JSON alias with no resolved target and local SCSS custom properties', () => {
    const t = measure(
      {
        'catalog.json': JSON.stringify({ color: { known: '#fff', absent: '{color.target}' } }),
        'app.jsx':
          '<div style={{color: tokens.color.absent, backgroundColor: tokens.color.known}} />',
        'app.scss': ':root { --ds-local: 8px; } .box { padding: var(--ds-local); }',
      },
      { source: 'catalog.json' },
    ).tokens;
    expect(t.totals).toMatchObject({ tokenized: 1, ghosts: 2, hardcoded: 0 });
    expect(t.findings.map((finding) => [finding.token, finding.suggestion])).toEqual([
      ['color.absent', expect.stringContaining('declared in the supplied catalog')],
      ['--ds-local', expect.stringContaining('declared in this stylesheet at line 1')],
    ]);
  });

  it('names the actual unresolved catalog key when only the full JS path is declared', () => {
    const t = measure(
      {
        'catalog.json': JSON.stringify({ 'theme.color.missing': '{other}', known: '#fff' }),
        'app.jsx': '<div style={{color: theme.color.missing}} />',
      },
      { source: 'catalog.json' },
    ).tokens;
    expect(t.totals.ghosts).toBe(1);
    expect(t.findings[0]?.token).toBe('color.missing');
    expect(t.findings[0]?.suggestion).toContain(
      'theme.color.missing is declared in the supplied catalog',
    );
  });

  describe('MUI token suggestions', () => {
    const hint = 'Check that theme is in scope here.';
    function sample(style: string, catalog: object, mui = true) {
      const root = project({
        'ui.jsx': '<div style={{' + style + '}}/>',
        'tokens.json': JSON.stringify(catalog),
      });
      const manifest = mui ? readManifest('manifests/mui.json') : acme;
      const { report, scope } = scanWithScope(
        root,
        { ...manifest, tokens: { source: 'tokens.json' } },
        1,
        root,
      );
      return { report: reportV2Schema.parse(report), scope };
    }

    it.each([
      ['ocean.700', 'theme.palette.ocean["700"]', '#123456', 'exact'],
      ['deep-blue.050', 'theme.palette["deep-blue"]["050"]', '#123457', 'near'],
      ['a"b', 'theme.palette["a\\"b"]', '#123456', 'exact'],
      ['accent.main', 'theme.palette.accent.main', '#123456', 'exact'],
    ])(
      'formats %s as an expression and preserves the catalog lookup',
      (name, example, hex, kind) => {
        const key = 'palette.' + name;
        const catalog = { [key]: '#123456' };
        const { report, scope } = sample('color:"' + hex + '"', catalog);
        const [match] = report.tokens.findings;
        expect(match).toMatchObject({ kind, token: key });
        const expression = match!.suggestion
          .replace(/^(Consider|Compare with) /, '')
          .split(' (')[0]!;
        expect(() => new Script('"use strict";(' + expression + ')')).not.toThrow();
        expect(expression).toBe(example);
        expect(match!.suggestion).toContain(hint);
        expect(renderTerminal(report, 1)).toContain(match!.suggestion);
        expect(renderReview(report, scope)).toContain(hint);
        expect(sample('color:' + expression, catalog).report.tokens.references).toMatchObject([
          { token: key, verified: true },
        ]);
      },
    );

    it('warns once for alternatives and valid spacing calls even without a theme binding', () => {
      const { findings } = sample('color:"#123456",gap:"12px"', {
        palette: { 'alt-blue': '#123456', ocean: { 700: '#123456' } },
        spacing: { '1.5': '12px' },
      }).report.tokens;
      expect(findings).toHaveLength(2);
      expect(findings[0]!.suggestion).toContain('theme.palette["alt-blue"]');
      expect(findings[0]!.suggestion).toContain('theme.palette.ocean["700"]');
      expect(findings[1]!.suggestion).toContain('theme.spacing(1.5)');
      for (const f of findings) expect(f.suggestion.split(hint)).toHaveLength(2);
    });

    it('leaves an excluded zero factor as a label and suggests a counted neighbor', () => {
      const catalog = { spacing: { 0: '9px', 1: '12px' } };
      const { findings } = sample('gap:"9px",padding:"12px"', catalog).report.tokens;
      expect(findings[0]!.suggestion).toContain('Consider spacing.0 ');
      expect(findings[0]!.suggestion).not.toContain(hint);
      expect(findings[1]!.suggestion).toContain('Consider theme.spacing(1) ');
      expect(
        sample('gap:theme.spacing(0),padding:theme.spacing(1)', catalog).report.tokens.references,
      ).toMatchObject([{ token: 'spacing.1', verified: true }]);
    });

    it('leaves raw catalog labels, CSS variables and unmatched values alone', () => {
      const catalog = { 'palette.600': '#123456', 'spacing.01': '8px', '--gap': '12px' };
      const { report: plain } = sample('color:"#123456"', catalog, false);
      const css = measure(
        { 'a.css': 'a{color:#123456}', 'tokens.json': JSON.stringify(catalog) },
        { source: 'tokens.json' },
        true,
      );
      for (const report of [plain, css]) {
        expect(report.tokens.findings[0]!.suggestion).toContain('Consider palette.600 ');
      }
      const { findings } = sample('gap:"8px",padding:"12px",left:"23px"', catalog).report.tokens;
      expect(findings[0]!.suggestion).toContain('Consider spacing.01 ');
      expect(findings[1]!.suggestion).toContain('Consider var(--gap) ');
      expect(findings[2]!.kind).toBe('unmatched');
      for (const f of [...plain.tokens.findings, ...css.tokens.findings, ...findings])
        expect(f.suggestion).not.toContain(hint);
    });
  });

  describe('written JSX paint attributes outside token usage', () => {
    it('warns about actual written color and paint values while preserving every score and row', () => {
      const root = project({
        'catalog.css': ':root { --ds-ink: #123456; --ds-exempt: #fff; }',
        'App.tsx': [
          'export function App({ props, name, active, dynamic }: any) {',
          '  return <>',
          '    <svg><path fill="#ffffff" stroke={"rgb(0, 0, 0)"} />',
          '      <text color="black" fill={"var(--ds-ink)"}>label</text>',
          '      <stop stopColor={`#123`} />',
          '    </svg>',
          '    <Widget fill="&#35;123456" color="#fff" {...props} />',
          '    <Widget color="red" />',
          '    <Widget color="primary" fill="none" stroke="currentColor" />',
          '    <Widget color={dynamic} fill={`var(--ds-${name})`} stroke={active ? "red" : "blue"} />',
          '    <Widget fill="url(#gradient)" stroke="$ds-ink" color="#invalid" />',
          '    <Widget color="var(--ds-exempt)" fill="#abcdef" />',
          '    <Widget data-color="#fff" backgroundColor="#fff" />',
          '    <div style={{color: "var(--ds-ink)", backgroundColor: "#123456"}} />',
          '  </>;',
          '}',
        ].join('\n'),
        'Ignored.tsx': '<svg fill="#fff" />',
        '.dsconsumeignore': 'Ignored.tsx\n',
        'Broken.tsx': '<svg fill="#fff" >',
        'tests/Fixtures.tsx': '<svg fill="#fff" />',
      });
      const manifest = {
        ...acme,
        components: [],
        tokens: {
          source: 'catalog.css',
          allowlist: ['--ds-exempt', '#abcdef'],
        },
      };
      const { report, scope } = scanWithScope(root, manifest, 1, root);
      const t = reportV2Schema.parse(report).tokens;
      expect(report.coverage).toMatchObject({ eligibleFiles: 2, parsedFiles: 1 });
      expect(t.totals).toMatchObject({
        tokenized: 1,
        hardcoded: 1,
        exact: 1,
        ghosts: 0,
        unverified: 0,
        tokenUsage: { value: 0.5, reason: null },
      });
      expect(t.references.map((r) => r.property)).toEqual(['color']);
      expect(t.findings.map((f) => f.property)).toEqual(['backgroundColor']);
      const lead = scope.messages[0]!;
      expect(lead).toContain(
        '8 written JSX color/paint attributes with static color or var() values are outside token usage',
      );
      expect(lead).toContain(
        'Check the prop semantics and actual renderer, including static SVG or image exports',
      );
      for (const example of [
        'App.tsx:3:16 (fill)',
        'App.tsx:3:31 (stroke)',
        'App.tsx:4:13 (color)',
        'App.tsx:4:27 (fill)',
        'App.tsx:5:13 (stopColor)',
      ])
        expect(lead).toContain(example);
      expect(lead).toContain('and 3 more');
      expect(lead).not.toMatch(/Ignored|Broken|Fixtures|#fff/);
      expect(renderTerminal(report, 0, scope)).toContain(lead);
      expect(renderReview(report, scope)).toContain(lead);
      const base = scanWithScope(root, acme, 1, root);
      expect(base.scope.messages.join(' ')).not.toContain('color/paint attributes');
    });

    it('keeps the bounded warning when a token-only scan has no catalog or scored decisions', () => {
      const root = project({
        'App.tsx': '<path floodColor="#123" lightingColor="var(--x)" strokeWidth="4" />',
      });
      const { report, scope } = scanWithScope(
        root,
        { ...acme, components: [], tokens: {} },
        1,
        root,
      );
      const t = reportV2Schema.parse(report).tokens;
      expect(t.totals).toMatchObject({
        tokenized: 0,
        hardcoded: 0,
        ghosts: 0,
        unverified: 0,
        tokenUsage: { value: null },
      });
      expect(t.findings).toEqual([]);
      expect(t.references).toEqual([]);
      expect(scope.messages[0]).toContain('2 written JSX color/paint attributes');
      expect(scope.messages[0]).toContain('(floodColor)');
      expect(scope.messages[0]).toContain('(lightingColor)');
    });

    it('does not warn about ordinary style contexts or unsupported dynamic or enum props', () => {
      const root = project({
        'App.tsx':
          '<Widget color="primary" fill="none" stroke={dynamic} style={{color: "#123456"}} />',
        'catalog.css': ':root { --ds-ink: #123456; }',
      });
      const { report, scope } = scanWithScope(
        root,
        { ...acme, tokens: { source: 'catalog.css' } },
        1,
        root,
      );
      expect(reportV2Schema.parse(report).tokens.totals).toMatchObject({ hardcoded: 1, exact: 1 });
      expect(scope.messages.join(' ')).not.toContain('color/paint attributes');
    });
  });

  describe('shared style contexts', () => {
    function shared(styles: string, first: string, second: string, mui = true) {
      const dir = project({
        'App.tsx': [
          "import { Button } from '" + (mui ? '@mui/material' : '@acme/ds') + "';",
          'const shared = ' + styles + ';',
          'export function One() { return <Button ' + first + '/> }',
          'export function Two() { return <Button ' + second + '/> }',
        ].join('\n'),
        'tokens.json': '{"spacing":{"2":"16px"},"--ds-gap":"8px"}',
      });
      const manifest = mui ? readManifest('manifests/mui.json') : acme;
      const { report, scope } = scanWithScope(
        dir,
        { ...manifest, tokens: { source: 'tokens.json' } },
        1,
        dir,
      );
      expect(report.totals.dsInstances).toBe(2);
      return { tokens: reportV2Schema.parse(report).tokens, scope, report };
    }

    it.each([
      ['padding: 2', 'sx={shared}'],
      ['padding: 2', 'sx={[shared]}'],
      ['padding: 2', 'sx={{...shared}}'],
      ['padding: 2', 'slotProps={{root:{sx:shared}}}'],
      ['gap: 3', 'sx={shared}'],
      ['width: 1', 'sx={shared}'],
      ['width: 0.5', 'sx={shared}'],
      ['color: "primary.main"', 'sx={shared}'],
    ])('excludes only the conflicting %s across %s and style in either order', (item, sx) => {
      const style = 'style={shared}';
      const body = '{ ' + item + ', top: "9px", left: "var(--ds-gap)" }';
      const a = shared(body, sx, style);
      const b = shared(body, style, sx);
      expect(a.tokens).toEqual(b.tokens);
      expect(a.tokens.totals).toMatchObject({
        hardcoded: 1,
        tokenized: 1,
        unverified: 0,
        ghosts: 0,
        tokenUsage: { value: 0.5 },
      });
      expect(a.tokens.findings.map((f) => f.property)).toEqual(['top']);
      expect(a.tokens.references.map((r) => r.property)).toEqual(['left']);
      for (const { report, scope } of [a, b]) {
        const lead = scope.messages[0]!;
        expect(lead).toMatch(/1 shared style value excluded.*App\.tsx:2:\d+.*style.*sx/);
        expect(renderTerminal(report, 0, scope)).toContain(lead);
        expect(renderReview(report, scope)).toContain(lead);
      }
    });

    it('leaves no rate or fabricated token rows when all values conflict', () => {
      const { tokens, scope } = shared('{ padding: 2, gap: 3 }', 'style={shared}', 'sx={shared}');
      expect(tokens.totals.tokenUsage.value).toBeNull();
      expect(tokens.categories).toEqual([]);
      expect(tokens.directories).toEqual([]);
      expect(scope.messages[0]).toContain('2 shared style values excluded');
    });

    it('selects the same three warning examples in declaration order, even for reversed callers', () => {
      const styles = '{ a: {padding:2}, b: {margin:2}, c: {gap:2}, d: {width:0.5} }';
      const forward = '[shared.a,shared.b,shared.c,shared.d]';
      const reverse = '[shared.d,shared.c,shared.b,shared.a]';
      const leads = [forward, reverse].map(
        (list) => shared(styles, 'sx={' + list + '}', 'css={' + list + '}').scope.messages[0],
      );
      expect(leads[0]).toMatch(/4 shared style values excluded.*padding.*margin.*gap.*and 1 more/);
      expect(leads[1]).toBe(leads[0]);
    });

    it.each([
      ['sx={shared}', 'sx={shared}', true, 1, 0],
      ['style={shared}', 'style={shared}', true, 0, 1],
      ['sx={shared}', 'data-options={shared}', true, 1, 0],
      ['sx={shared}', 'style={{padding: 2}}', true, 1, 1],
      ['sx={shared}', 'style={shared}', false, 0, 1],
    ] as const)('keeps unambiguous %s and %s (MUI %s)', (a, b, mui, tokenized, hardcoded) => {
      const { tokens, scope } = shared('{ padding: 2 }', a, b, mui);
      expect(tokens.totals).toMatchObject({ tokenized, hardcoded });
      expect(scope.messages.join(' ')).not.toContain('shared style');
    });
  });

  describe.each(['css', 'scss'])('physical %s catalog exclusion', (ext) => {
    it.each(['direct', 'linked root', 'linked parent', 'hard link', 'separate copy'])(
      'counts product declarations only with a %s',
      (mode) => {
        const theme = ':root{--ds-gap:8px}.example{padding:var(--ds-gap);gap:var(--ds-gap)}';
        const name = 'theme.' + ext;
        const dir = project({
          ['app/' + name]: theme,
          ['copy/' + name]: theme,
          'app/view.css': '.row{gap:var(--ds-gap);margin:13px}',
          'app/Panel.tsx': 'const item = <button/>;',
        });
        const app = join(dir, 'app');
        const other = join(dir, 'other');
        if (mode.startsWith('linked')) symlinkSync(app, other, 'junction');
        const copy = mode === 'separate copy';
        const source =
          mode === 'hard link'
            ? 'catalog.' + ext
            : join(copy ? 'copy' : mode === 'linked parent' ? 'other' : 'app', name);
        if (mode === 'hard link') linkSync(join(app, name), join(dir, source));
        const root = mode === 'linked root' ? other : app;
        const report = reportV2Schema.parse(scan(root, { ...acme, tokens: { source } }, 1, dir));
        const t = report.tokens;
        expect(t.stylesheets).toMatchObject({
          eligibleFiles: copy ? 2 : 1,
          parsedFiles: copy ? 2 : 1,
          failures: [],
        });
        expect(t.totals).toMatchObject({
          tokenized: copy ? 3 : 1,
          hardcoded: 1,
          tokenUsage: { value: copy ? 3 / 4 : 1 / 2 },
        });
        expect(t.references.map((r) => r.file)).toEqual(
          copy ? [name, name, 'view.css'] : ['view.css'],
        );
        expect(t.findings.map((r) => r.file)).toEqual(['view.css']);
        expect(report.totals.rawEquivalents).toBe(1);
      },
    );
  });

  it('retains v1 counts, separates style decisions from component usage and puts exact substitutions first', () => {
    const root = project({
      'tokens.css': ':root{--ds-brand:#c00;--ds-gap:8px;--ds-radius:4px}',
      'src/view.tsx':
        "import {Button} from '@acme/ds'; const x=<Button style={{ color:'var(--ds-brand)',padding:8,marginTop:13 }}/>",
      'src/a.module.scss':
        '.box { border: 1px solid #cc0000; padding: 0 8px 8px 100%; color:var(--ds-gone, #fff); border-radius:var(--ds-radius); }',
    });
    const base = scan(root, acme);
    const report = reportV2Schema.parse(
      scan(
        root,
        { ...acme, tokens: { source: 'tokens.css', primitives: ['--ds-radius'] } },
        2,
        root,
      ),
    );
    expect(base.schemaVersion).toBe('1.0.0');
    for (const key of ['totals', 'findings', 'components', 'directories', 'coverage'] as const)
      expect(report[key]).toEqual(base[key]);
    const t = report.tokens;
    expect(t.stylesheets).toMatchObject({ eligibleFiles: 1, parsedFiles: 1 });
    expect(t.totals).toEqual({
      tokenized: 2,
      hardcoded: 5,
      exact: 4,
      near: 0,
      unmatched: 1,
      ghosts: 1,
      primitives: 1,
      unverified: 0,
      tokenUsage: { value: 2 / 7, reason: null },
    });
    expect(t.findings.map((f) => f.kind)).toEqual([
      'exact',
      'exact',
      'exact',
      'exact',
      'unmatched',
      'ghost',
      'primitive',
    ]);
    expect(t.directories).toEqual([{ directory: 'src', ...t.totals }]);
    for (const f of t.findings) {
      const line = readFileSync(join(root, f.file), 'utf8').split('\n')[f.line - 1]!;
      expect(line.slice(f.column - 1).startsWith(f.value)).toBe(true);
      expect(f.snippet).toContain(f.value);
      expect(f.suggestion).toBeTruthy();
    }
    const preview = renderTerminal(report, 1);
    expect(preview).toContain('exact · padding');
    expect(preview).not.toContain('unmatched · marginTop');
  });

  it('separates missing, unresolved and primitive references and honors allowlists', () => {
    const t = measure(
      {
        'theme.scss': '$ds-danger:#f00; :root{--ds-danger: #f00; --ds-low: 8px}',
        'ui.scss':
          '.a{color:$ds-danger; background:var(--local); width:var(--ds-gone); height:22px; margin:var(--ds-low); padding:4px 8px}',
        'nested/app.js':
          'const view=<div style={{color:tokens.color.danger, margin:theme.missing.x}}/>',
      },
      { source: 'theme.scss', primitives: ['--ds-low'], allowlist: ['22px', '4px'] },
    ).tokens;
    expect(t.totals).toMatchObject({
      tokenized: 2,
      hardcoded: 1,
      ghosts: 3,
      unverified: 1,
      primitives: 1,
    });
    expect(t.references.find((r) => !r.verified)?.token).toBe('--local');
    expect(t.directories.find((r) => r.directory === 'nested')?.tokenUsage.value).toBeNull();
  });

  it('distinguishes MUI spacing units from pixels and tracks each argument position', () => {
    const view =
      "const v=<div sx={{p:2, color:'primary.main',width:1,margin:theme.spacing(1, 1, 0, 2)}} style={{padding:2}}/>";
    const run = (text: string) =>
      measure(
        {
          'theme.json': '{"spacing":{"1":"8px","2":"16px"},"palette":{"primary":{"main":"#fff"}}}',
          'app.jsx': text,
        },
        { source: 'theme.json' },
        true,
      ).tokens;
    // The numeric sx convention still applies by syntax. A native div
    // cannot establish an implicit MUI color lookup.
    const native = run(view);
    expect(native.totals).toMatchObject({ tokenized: 4, hardcoded: 1, unmatched: 1 });
    expect(native.references.map((r) => r.token)).toEqual([
      'spacing.2',
      'spacing.1',
      'spacing.1',
      'spacing.2',
    ]);
    expect(new Set(native.references.map((r) => r.column)).size).toBe(4);
    const t = run('import {Box} from "@mui/material";\n' + view.replace('<div', '<Box'));
    expect(t.references.filter((r) => r.token !== 'palette.primary.main')).toEqual(
      native.references.map((r) => ({ ...r, line: 2, snippet: view.replace('<div', '<Box') })),
    );
    expect(t.totals).toMatchObject({ tokenized: 5, hardcoded: 1, unmatched: 1 });
    expect(t.findings[0]).toMatchObject({ value: '2', context: 'style' });
    expect(new Set(t.references.map((r) => r.column)).size).toBe(5);
  });

  it('handles gradients, CSS functions, durations, typography and shadows while leaving data URLs alone', () => {
    const t = measure(
      {
        'theme.json': JSON.stringify({
          ink: '#ffffff',
          shade: '#fff',
          duration: '0.2s',
          typography: { body: { fontSize: '0.875rem' } },
        }),
        'page.css':
          '.box { background:linear-gradient(white, #fdfdfd); background-image:url("/red/32px"); transition: all 0.2s; border:1px solid currentColor; width:calc(100% - 8px); box-shadow:0 1px 4px #333; font-weight:600; line-height:0.875rem; z-index:0; }',
      },
      { source: 'theme.json' },
    ).tokens;
    expect(t.totals).toMatchObject({ hardcoded: 7, exact: 2, near: 1, unmatched: 4 });
    expect(t.findings[0]).toMatchObject({ token: 'ink', alternatives: ['shade'] });
    expect(t.findings[2]?.deltaE).toBeGreaterThan(0);
    expect(t.findings.find((f) => f.property === 'line-height')?.kind).toBe('unmatched');
    expect(t.totals.tokenUsage.value).toBe(0);
  });

  it('counts static utility mappings and arbitrary values independently from low severity className', () => {
    const t = measure(
      {
        'theme.json': '{"space":{"sm":"8px"}}',
        'app.tsx':
          "import {Button} from '@acme/ds';const root=<Button className='p-sm hover:bg-[#112233] w-[8px] unknown'/>",
      },
      { source: 'theme.json', utilities: { 'p-sm': { property: 'padding', token: 'space.sm' } } },
    );
    expect(t.totals).toMatchObject({ lowOnlyOverrides: 1, meaningfulOverrides: 0 });
    expect(t.tokens.totals).toMatchObject({ tokenized: 1, hardcoded: 2, exact: 0 });
  });

  it('reports no score without a catalog or eligible values, exposes parse failures and excludes ignored files', () => {
    const t = measure({
      'a.css': '.a {color:#f00; margin: var(--ds-gap);}',
      'bad.scss': '.a {',
      'dist/a.css': '.x{margin:2px}',
      '.dsconsumeignore': 'omit.css',
      'omit.css': '.x{color:red;}',
      'demo.stories.scss': 'p{margin:2px;}',
    }).tokens;
    expect(t.stylesheets).toMatchObject({
      eligibleFiles: 2,
      parsedFiles: 1,
      failures: [{ file: 'bad.scss', line: 1 }],
    });
    expect(t.totals).toMatchObject({
      hardcoded: 1,
      unverified: 1,
      ghosts: 0,
      tokenUsage: { value: null, reason: 'No token catalog supplied' },
    });
    const empty = measure(
      {
        'theme.css': ':root{--ds-name:8px}',
        'x.scss': 'a { padding:0; width:100%; border:1px solid currentColor; color:inherit; }',
      },
      { source: 'theme.css' },
    ).tokens;
    expect(empty.totals.tokenUsage).toEqual({
      value: null,
      reason: 'No verified tokens or hardcoded values',
    });
    expect(() => measure({ 'theme.json': '{}' }, { source: 'theme.json' })).toThrow(/No usable/);
  });

  it('keeps schema v2 in sync and allows a manifest with just the token signal', () => {
    expect(JSON.parse(readFileSync('schema/report-v2.json', 'utf8'))).toEqual(
      z.toJSONSchema(reportV2Schema, { reused: 'ref' }),
    );
    expect(manifestSchema.safeParse({ ...acme, components: [] }).success).toBe(false);
    expect(manifestSchema.safeParse({ ...acme, components: [], tokens: {} }).success).toBe(true);
  });

  it('resolves catalog paths next to the manifest, lets a CLI option override them and reruns deterministically', () => {
    const cwd = project({
      'ds/manifest.json': JSON.stringify({ ...acme, tokens: { source: 'theme.css' } }),
      'ds/theme.css': ':root{--ds-gap:8px;}',
      'override.json': '{"gap":"12px"}',
      'app/ui.css': 'a{margin:8px;}',
    });
    const run = (...options: string[]) => {
      successfulNode(
        [resolve('dist/cli.js'), 'scan', 'app', '-m', 'ds/manifest.json', ...options],
        cwd,
      );
      return reportV2Schema.parse(
        JSON.parse(readFileSync(join(cwd, 'dsconsume-report.json'), 'utf8')),
      );
    };
    const initial = run();
    expect(anyReportSchema.safeParse(initial).success).toBe(true);
    expect(initial.tokens.totals.exact).toBe(1);
    expect(run()).toEqual(initial);
    const changed = run('--tokens', 'override.json');
    expect(changed.tokens.totals.exact).toBe(0);
    expect(changed.tokens.catalog?.sha256).not.toEqual(initial.tokens.catalog?.sha256);
  }, 20_000);
});

describe('catalog evidence and MUI spacing shorthand', () => {
  function spacing(code: string, mui = true) {
    return measure(
      { 'app.tsx': code, 'theme.json': '{"spacing":{"1":"8px","2":"16px"}}' },
      { source: 'theme.json' },
      mui,
    );
  }
  it('locates the implicit first step at the call and each nonzero step at its argument', () => {
    const code =
      '<div style={{margin:theme.spacing(),padding:theme.spacing(1,"auto",-2,1),gap:theme.spacing(0,2)}}/>';
    const t = spacing(code).tokens;
    expect(t.references.map((r) => [r.token, r.column])).toEqual([
      ['spacing.1', code.indexOf('theme.') + 1],
      ['spacing.1', code.indexOf('1,') + 1],
      ['spacing.2', code.indexOf('-2') + 1],
      ['spacing.1', code.indexOf('1)') + 1],
      ['spacing.2', code.indexOf('2)') + 1],
    ]);
    expect(t.totals).toMatchObject({ tokenized: 5, ghosts: 0, hardcoded: 0 });
  });
  it('reports missing steps without turning auto into a token', () => {
    const t = spacing(
      '<div style={{margin:theme.spacing("auto",3),padding:theme.spacing("auto")}}/>',
    ).tokens;
    expect(t.findings.map((f) => [f.kind, f.token])).toEqual([['ghost', 'spacing.3']]);
    expect(t.references).toEqual([]);
  });
  it('skips dynamic and arbitrary mixed lists and preserves the non-MUI numeric convention', () => {
    const code =
      '<div style={{margin:theme.spacing(1,n),padding:theme.spacing(1,"other"),gap:theme.spacing(1,2)}}/>';
    for (const mui of [true, false])
      expect(spacing(code, mui).tokens.references.map((r) => r.token)).toEqual([
        'spacing.1',
        'spacing.2',
      ]);
    expect(
      spacing('<div style={{margin:theme.spacing(),padding:theme.spacing(1,"auto")}}/>', false)
        .tokens.references,
    ).toEqual([]);
  });
  it('requires a call before interpreting a key as spacing arguments', () => {
    const code = `<div style={{margin:theme['spacing()'],padding:theme['spacing(1)'],gap:theme['spacing'](2)}}/>`;
    for (const mui of [true, false]) {
      const t = spacing(code, mui).tokens;
      expect(t.references.map((r) => r.token)).toEqual(['spacing.2']);
      expect(t.findings.map((f) => f.token)).toEqual(['spacing()', 'spacing(1)']);
    }
  });
  it('keeps literal catalog keys and ignores overflowing numeric steps', () => {
    for (const mui of [true, false]) {
      const t = measure(
        {
          'app.tsx': `<div style={{margin:theme['spacing()'],padding:theme['spacing(1)'],gap:theme.spacing(1e999,2)}}/>`,
          'theme.json': '{"spacing()":"4px","spacing(1)":"6px","spacing":{"2":"16px"}}',
        },
        { source: 'theme.json' },
        mui,
      ).tokens;
      expect(t.references.map((r) => r.token)).toEqual(['spacing()', 'spacing(1)', 'spacing.2']);
      expect(t.findings).toEqual([]);
    }
  });
  it('explains token-name migration and mode checks in terminal and offline review', () => {
    const advice =
      'A token rename can leave usage unchanged. Compare source locations, unresolved counts and effective values in each theme.';
    const root = project({
      'app.tsx': '<div style={{color: theme.palette.ink}}/>',
      'theme.json': '{"palette":{"ink":"#223344"}}',
    });
    const { report, scope } = scanWithScope(
      root,
      { ...acme, tokens: { source: 'theme.json' } },
      1,
      root,
    );
    expect(renderTerminal(report, 1)).toContain(advice);
    expect(renderReview(report, scope)).toContain(advice);
  });

  it('explains the catalog and denominator only when usage has a score', () => {
    const advice =
      'A literal can leave the denominator and raise usage without a new verified reference.';
    for (const value of ['theme.spacing(1)', '12']) {
      const summary = renderTerminal(spacing('<div style={{margin:' + value + '}}/>'), 1);
      expect(summary).toContain('Verified means the name matched the catalog.');
      expect(summary).toContain(advice);
    }
    expect(renderTerminal(spacing('<div/>'), 1)).not.toContain(advice);
    expect(renderTerminal(scan(project({ 'app.jsx': '<div/>' }), acme), 1)).not.toContain(advice);
  });
});
