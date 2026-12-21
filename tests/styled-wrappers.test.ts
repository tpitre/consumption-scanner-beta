import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { inspect, renderInventory } from '../src/inspect.js';
import { scanWithScope } from '../src/scan.js';
import type { Manifest } from '../src/core/manifest.js';

const manifest: Manifest = {
  version: 'styled-policy',
  packages: ['@acme/ds'],
  components: [
    { name: 'Button', export: 'Button', replaces: ['button'] },
    { name: 'MenuItem', export: 'Menu.Item', replaces: [] },
  ],
  overrideProps: ['style', 'className'],
};

function sample(files: Record<string, string>, run: (root: string) => void) {
  const root = mkdtempSync(join(tmpdir(), 'dsconsume-styled-'));
  try {
    for (const [file, body] of Object.entries(files)) {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body);
    }
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('styled-components base inventory', () => {
  it('links static definitions and written callers without adding sites or findings', () => {
    sample(
      {
        'wrappers.tsx': [
          "import styled, { styled as make } from 'styled-components';",
          "import { Button, Menu as M, Other } from '@acme/ds';",
          'const Base = Button;',
          'export const Wrapped = styled<Props>(Base)<Props>`padding: 8px;`;',
          'export const Item = make(M.Item)`color: red;`;',
          'export const Outside = styled(Other)`margin: 2px;`;',
          'export const Unused = styled(Button)`padding: 1px;`;',
          'export const Kit = { Wrapped };',
        ].join('\n'),
        'view.tsx': [
          "import { Wrapped as Local, Kit, Item, Outside } from './wrappers';",
          "import { Button } from '@acme/ds';",
          'const Alias = Local; const Registry = { Wrapped: Local };',
          'export const View = () => <>',
          '<Alias/><Registry.Wrapped/><Item/><Outside/><Alias/><Kit.Wrapped/>',
          '<Button style={{padding: 9}}/><button/>',
          '</>;',
        ].join('\n'),
        'ignored.test.tsx':
          "import styled from 'styled-components'; import {Button} from '@acme/ds'; const X=styled(Button)`a:b`; export const y=<X/>;",
        'failed.tsx':
          "import styled from 'styled-components'; import {Button} from '@acme/ds'; const X=styled(Button)`a:b`; <",
      },
      (root) => {
        const inspected = inspect(root, manifest);
        const { report, scope, inventory } = scanWithScope(root, manifest, 1, root, true);
        expect(
          inspected.styled.map(({ base, mapped, line, callers }) => ({
            base,
            mapped,
            line,
            callers: callers.map((c) => [c.file, c.line, c.column]),
          })),
        ).toEqual([
          {
            base: 'Button',
            mapped: true,
            line: 4,
            callers: [
              ['view.tsx', 5, 1],
              ['view.tsx', 5, 9],
              ['view.tsx', 5, 45],
            ],
          },
          { base: 'MenuItem', mapped: true, line: 5, callers: [['view.tsx', 5, 28]] },
          { base: '@acme/ds · Other', mapped: false, line: 6, callers: [['view.tsx', 5, 35]] },
          { base: 'Button', mapped: true, line: 7, callers: [] },
        ]);
        expect(report.coverage).toMatchObject({ eligibleFiles: 3, parsedFiles: 2 });
        expect(report.totals).toMatchObject({
          dsInstances: 1,
          rawEquivalents: 1,
          meaningfulOverrides: 1,
        });
        expect(inventory?.sites.map((s) => [s.file, s.line, s.kind])).toEqual([
          ['view.tsx', 6, 'ds'],
          ['view.tsx', 6, 'raw'],
        ]);
        expect(report.findings).toHaveLength(2);
        expect(scope.messages.join('\n')).toContain(
          '4 styled-components tagged-template definitions',
        );
        expect(scope.messages.join('\n')).toContain('5 linked JSX caller sites');
        expect(renderInventory(inspected, 10)).toContain('wrappers.tsx:4');
      },
    );
  });

  it('excludes unrelated factories, runtime-mutable bindings, native and local bases', () => {
    sample(
      {
        'view.tsx': [
          "import styled from 'styled-components';",
          "import fake from 'other-styled';",
          "import { Button } from '@acme/ds';",
          "import { Button as Unrelated } from '@other/ui';",
          "import type { Other } from '@acme/ds';",
          'const Local = () => null;',
          'const Good = styled(Button)`a:b`;',
          'const WrongFactory = fake(Button)`a:b`;',
          'const WrongBase = styled(Unrelated)`a:b`;',
          'const TypeOnly = styled(Other)`a:b`;',
          "const Native = styled('button')`a:b`;",
          'const NativeDot = styled.button`a:b`;',
          'const LocalBase = styled(Local)`a:b`;',
          'let Mutable = Good; Mutable = Local;',
          'const Registry = { Item: Good }; Registry.Item = Local;',
          'function shadow(styled: any) { const X=styled(Button)`a:b`; return <X/>; }',
          'export const View = () => <><Good/><Mutable/><Registry.Item/><WrongFactory/><WrongBase/><TypeOnly/><Native/><NativeDot/><LocalBase/><Button/><button/></>;',
        ].join('\n'),
      },
      (root) => {
        const inspected = inspect(root, manifest);
        expect(inspected.styled.map((d) => [d.base, d.line, d.callers.length])).toEqual([
          ['Button', 7, 1],
        ]);
        const { report, scope } = scanWithScope(root, manifest);
        expect(report.totals).toMatchObject({ dsInstances: 1, rawEquivalents: 1 });
        expect(scope.messages.join('\n')).toContain('1 linked JSX caller site');
      },
    );
  });

  it('resolves supported aliases and subpaths while excluding unrelated mappings', () => {
    sample(
      {
        'package.json': JSON.stringify({
          dependencies: {
            'style-alias': 'npm:styled-components@6',
            'foreign-style': 'npm:other-styled@1',
            'ds-alias': 'npm:@acme/ds@1',
            'foreign-ds': 'npm:other-ui@1',
          },
        }),
        'factory.ts': "export { default as styled } from 'style-alias';",
        'view.tsx': [
          "import {styled as make} from './factory';",
          "import * as SC from 'styled-components';",
          "import {Button as B} from 'ds-alias';",
          "import {Other} from '@acme/ds/extra';",
          "import bad from 'foreign-style';",
          "import {Button as Foreign} from 'foreign-ds';",
          'const X=make(B)`a:b`; const Y=SC.styled(Other)`a:b`;',
          'const Bad=bad(B)`a:b`; const Wrong=make(Foreign)`a:b`;',
          'const Chained=make(B).attrs({})`a:b`;',
          'export const View=<><X/><Y/><Bad/><Wrong/><Chained/></>;',
        ].join('\n'),
      },
      (root) => {
        expect(
          inspect(root, manifest).styled.map((d) => [d.base, d.mapped, d.callers.length]),
        ).toEqual([
          ['Button', true, 1],
          ['@acme/ds/extra · Other', false, 1],
        ]);
        expect(scanWithScope(root, manifest).report.totals).toMatchObject({
          dsInstances: 0,
          rawEquivalents: 0,
        });
      },
    );
  });

  it('reports direct Emotion template bases through verified import and local aliases without scoring the wrappers', () => {
    sample(
      {
        'factory.ts': "export { default as make } from '@emotion/styled';",
        'wrappers.tsx': [
          "import styled from '@emotion/styled';",
          "import {make} from './factory';",
          "import sc from 'styled-components';",
          "import {Button, Menu, Other} from '@acme/ds';",
          'export const Primary = styled(Button)`color: red;`;',
          'export const Item = make(Menu.Item)`margin: 2px;`;',
          'export const Outside = make(Other)`padding: 2px;`;',
          'export const Legacy = sc(Button)`margin: 1px;`;',
          'const Derived = styled(Primary)`color: blue;`;',
        ].join('\n'),
        'view.tsx': [
          "import {Primary, Item, Outside, Legacy} from './wrappers';",
          "import {Button, Menu} from '@acme/ds';",
          'const Alias = Primary;',
          'export const View = <><Alias/><Item/><Outside/><Legacy/><Button/><Menu.Item/><button/></>;',
        ].join('\n'),
      },
      (root) => {
        const inspected = inspect(root, manifest);
        expect(inspected.styled.map((d) => [d.base, d.mapped, d.line, d.callers.length])).toEqual([
          ['Button', true, 5, 1],
          ['MenuItem', true, 6, 1],
          ['@acme/ds · Other', false, 7, 1],
          ['Button', true, 8, 1],
        ]);
        expect(inspected.styled.map((d) => d.factory)).toEqual([
          '@emotion/styled',
          '@emotion/styled',
          '@emotion/styled',
          'styled-components',
        ]);
        const { report, scope, inventory } = scanWithScope(root, manifest, 1, root, true);
        expect(report.totals).toMatchObject({ dsInstances: 1, rawEquivalents: 1 });
        expect(inventory?.sites.map((s) => [s.component, s.kind])).toEqual([
          ['Button', 'ds'],
          ['Button', 'raw'],
        ]);
        expect(report.findings).toHaveLength(1);
        const text = renderInventory(inspected, 20);
        expect(text).toContain('3 @emotion/styled tagged-template definitions');
        expect(text).toContain('1 styled-components tagged-template definition');
        expect(text).toContain('wrappers.tsx:5');
        expect(text).toContain('view.tsx:4');
        expect(scope.messages.join('\n')).toContain(
          '3 @emotion/styled tagged-template definitions',
        );
        expect(scope.messages.join('\n')).toContain('root may be changed or passed to other code');
        expect(JSON.stringify(report)).not.toContain('@emotion/styled tagged-template');
      },
    );
  });

  it('keeps unsupported Emotion factories and derived or mutable wrappers outside the diagnostic', () => {
    sample(
      {
        'view.tsx': [
          "import emotion, {styled as named} from '@emotion/styled';",
          "import fake from 'other-styled';",
          "import {Button} from '@acme/ds';",
          'const Good = emotion(Button)`a:b`;',
          'const Named = named(Button)`a:b`;',
          'const Wrong = fake(Button)`a:b`;',
          'const Derived = emotion(Good)`a:b`;',
          'const Options = emotion(Button, {})`a:b`;',
          'const ObjectStyle = emotion(Button)({padding: 2});',
          "const Native = emotion('button')`a:b`;",
          'let Mutable = Good; Mutable = () => null;',
          'function shadow(emotion: any) { return emotion(Button)`a:b`; }',
          'export const View = <><Good/><Named/><Wrong/><Derived/><Options/><ObjectStyle/><Native/><Mutable/></>;',
        ].join('\n'),
        'ignored.test.tsx':
          "import emotion from '@emotion/styled'; import {Button} from '@acme/ds'; const X=emotion(Button)`a:b`;",
        'failed.tsx':
          "import emotion from '@emotion/styled'; import {Button} from '@acme/ds'; const X=emotion(Button)`a:b`; <",
      },
      (root) => {
        const inspected = inspect(root, manifest);
        expect(inspected.styled.map((d) => [d.base, d.line, d.callers.length])).toEqual([
          ['Button', 4, 1],
          ['Button', 9, 1],
        ]);
        const { report, scope } = scanWithScope(root, manifest);
        expect(report.coverage).toMatchObject({ eligibleFiles: 2, parsedFiles: 1 });
        expect(report.totals).toMatchObject({ dsInstances: 0, rawEquivalents: 0 });
        expect(scope.messages.join('\n')).toContain('1 @emotion/styled tagged-template definition');
        expect(scope.messages.join('\n')).toContain(
          '1 @emotion/styled object-style call definition',
        );
      },
    );
  });

  it('links direct Emotion object and callback constructions, including verified static options', () => {
    sample(
      {
        'package.json': JSON.stringify({
          dependencies: { alias: 'npm:@emotion/styled@11' },
        }),
        'factory.ts': "export { default as make } from '@emotion/styled';",
        'wrappers.tsx': [
          "import emotion, { styled as wrongNamed } from '@emotion/styled';",
          "import alias from 'alias';",
          "import sc from 'styled-components';",
          "import fake from 'other-styled';",
          "import { Button, Other } from '@acme/ds';",
          "import { make } from './factory';",
          'export const Tagged = emotion(Button)`padding: 1px;`;',
          'export const ObjectStyle = emotion(Button)({ padding: 2 });',
          'export const Callback = emotion(Button)<{ value?: number }>(p => ({ padding: p.value }));',
          "export const Options = emotion(Button, { shouldForwardProp: (prop: string) => prop !== '$x' })(({ $x }: { $x: number }) => ({ padding: $x }));",
          "export const Outside = make(Other)({ margin: '2px' });",
          'export const Aliased = alias(Button)({ padding: 3 });',
          'export const TaggedSc = sc(Button)`color: red;`;',
          'export const Bare = emotion(Button);',
          'export const WrongFactory = fake(Button)({ margin: 1 });',
          'export const WrongNamed = wrongNamed(Button)({ margin: 1 });',
          'export const Derived = emotion(ObjectStyle)({ margin: 1 });',
          "export const Native = emotion('button')({ margin: 1 });",
          'const pick = () => Button;',
          'export const DynamicBase = emotion(pick())({ margin: 1 });',
          'const opts = { shouldForwardProp: (_: string) => true };',
          'export const DynamicOptions = emotion(Button, opts)({ margin: 1 });',
          'export const SpreadOptions = emotion(Button, { ...opts })({ margin: 1 });',
          'const rows = [{ padding: 1 }];',
          'export const SpreadStyles = emotion(Button)(...rows);',
          'export const EmptyStyles = emotion(Button)();',
          'export const UnknownKey = emotion(Button, { arbitrary: true })({ margin: 1 });',
          'export const Unrelated = emotion(function Local() { return null; })({ margin: 1 });',
          "export const Chained = emotion(Button)({ margin: 1 }).withComponent('a');",
          'export function shadow(emotion: any) { const Shadow = emotion(Button)({ margin: 1 }); return <Shadow/>; }',
        ].join('\n'),
        'view.tsx': [
          "import { Button } from '@acme/ds';",
          "import { Tagged, ObjectStyle, Callback, Options, Outside, Aliased, TaggedSc, Bare, WrongFactory, WrongNamed, Derived, Native, DynamicBase, DynamicOptions, SpreadOptions, SpreadStyles, EmptyStyles, UnknownKey, Unrelated, Chained } from './wrappers';",
          'const Renamed = ObjectStyle;',
          'export const View = () => <>',
          '  <Tagged/><ObjectStyle/><Renamed as="a"/><Callback/><Options/><Outside/><Aliased/><TaggedSc/>',
          '  <Bare/><WrongFactory/><WrongNamed/><Derived/><Native/><DynamicBase/><DynamicOptions/><SpreadOptions/><SpreadStyles/><EmptyStyles/><UnknownKey/><Unrelated/><Chained/>',
          '  <Button style={{ padding: 9 }}/><button/>',
          '</>;',
        ].join('\n'),
        'ignored.test.tsx':
          "import styled from '@emotion/styled'; import { Button } from '@acme/ds'; const Ignored=styled(Button)({padding:1}); export const V=<Ignored/>;",
        'failed.tsx':
          "import styled from '@emotion/styled'; import { Button } from '@acme/ds'; const Failed=styled(Button)({padding:1}); <",
      },
      (root) => {
        const inspected = inspect(root, manifest);
        expect(
          inspected.styled.map((d) => [
            d.base,
            d.mapped,
            d.line,
            d.column,
            d.callers.map((c) => [c.file, c.line, c.column]),
          ]),
        ).toEqual([
          ['Button', true, 7, 23, [['view.tsx', 5, 3]]],
          [
            'Button',
            true,
            8,
            28,
            [
              ['view.tsx', 5, 12],
              ['view.tsx', 5, 26],
            ],
          ],
          ['Button', true, 9, 25, [['view.tsx', 5, 43]]],
          ['Button', true, 10, 24, [['view.tsx', 5, 54]]],
          ['@acme/ds · Other', false, 11, 24, [['view.tsx', 5, 64]]],
          ['Button', true, 12, 24, [['view.tsx', 5, 74]]],
          ['Button', true, 13, 25, [['view.tsx', 5, 84]]],
        ]);
        const text = renderInventory(inspected, 100);
        expect(text).toContain(
          '5 @emotion/styled object-style call definitions with a listed-package base (4 with mapped base paths). 6 linked JSX caller sites outside the score.',
        );
        expect(text).toContain(
          'wrappers.tsx:8:28 (Button, mapped base, @emotion/styled, object-style call, 2 callers) → view.tsx:5:12',
        );
        expect(text).toContain('1 styled-components tagged-template definition');
        const { report, scope, inventory } = scanWithScope(root, manifest, 1, root, true);
        expect(report.coverage).toMatchObject({ eligibleFiles: 4, parsedFiles: 3 });
        expect(report.totals).toMatchObject({
          dsInstances: 1,
          rawEquivalents: 1,
          meaningfulOverrides: 1,
        });
        expect(inventory?.sites.map((s) => [s.file, s.line, s.kind])).toEqual([
          ['view.tsx', 7, 'ds'],
          ['view.tsx', 7, 'raw'],
        ]);
        expect(report.findings).toHaveLength(2);
        expect(scope.messages[0]).toContain('5 @emotion/styled object-style call definitions');
        expect(scope.messages.join('\n')).toContain(
          'Check the original base, styling, caller and forwarded behavior in source.',
        );
      },
    );
  });

  it('requires a complete direct object-style construction and written supported arguments', () => {
    sample(
      {
        'view.tsx': [
          "import styled from '@emotion/styled';",
          "import sc from 'styled-components';",
          "import { Button } from '@acme/ds';",
          "const Good = (styled(Button, { label: 'good', target: 'good-target' })({ padding: 1 }, function () { return { margin: 1 }; }));",
          'const Default = styled(Button)({ padding: 1 });',
          'const Kit = { Nested: styled(Button)({ padding: 2 }) };',
          'const DynamicStyle = styled(Button)(styleValue);',
          'const OptionalInner = styled?.(Button)({ padding: 1 });',
          'const OptionalOuter = styled(Button)?.({ padding: 1 });',
          'const DuplicateOption = styled(Button, { label: "a", label: "b" })({ padding: 1 });',
          'const ComputedOption = styled(Button, { ["label"]: "a" })({ padding: 1 });',
          'const DynamicLabel = styled(Button, { label: someLabel })({ padding: 1 });',
          'const DynamicForward = styled(Button, { shouldForwardProp: filter })({ padding: 1 });',
          'const WrongLabel = styled(Button, { label: 1 })({ padding: 1 });',
          'const WrongForward = styled(Button, { shouldForwardProp: true })({ padding: 1 });',
          'const StyledComponentsObject = sc(Button)({ padding: 1 });',
          'let Mutable = styled(Button)({ padding: 1 }); Mutable = () => null;',
          'export default styled(Button)({ padding: 2 });',
          '<><Good/><Default/><Kit.Nested/><DynamicStyle/><OptionalInner/><OptionalOuter/><DuplicateOption/><ComputedOption/><DynamicLabel/><DynamicForward/><WrongLabel/><WrongForward/><StyledComponentsObject/><Mutable/></>;',
        ].join('\n'),
        'caller.tsx': "import Named from './view'; export const caller = <Named/>;",
      },
      (root) => {
        const { styled } = inspect(root, manifest);
        const { report, scope } = scanWithScope(root, manifest);
        expect(styled.map((d) => [d.line, d.callers.length])).toEqual([
          [4, 1],
          [5, 1],
          [18, 1],
        ]);
        expect(scope.messages[0]).toContain('3 @emotion/styled object-style call definitions');
        expect(report.totals).toMatchObject({ dsInstances: 0, rawEquivalents: 0 });
      },
    );
  });

  it('honors an explicit Emotion npm alias and refuses a redirected factory', () => {
    sample(
      {
        'package.json': JSON.stringify({ dependencies: { aliases: 'npm:@emotion/styled@11' } }),
        'view.tsx':
          "import styled from 'aliases'; import {Button} from '@acme/ds'; const X=styled(Button)`a:b`; export const View=<X/>;",
      },
      (root) => {
        expect(inspect(root, manifest).styled.map((d) => [d.base, d.callers.length])).toEqual([
          ['Button', 1],
        ]);
      },
    );
    sample(
      {
        'tsconfig.json': JSON.stringify({
          compilerOptions: { paths: { '@emotion/styled': ['./fake.ts'] } },
        }),
        'fake.ts': 'export default function styled(x: any) { return () => x; }',
        'view.tsx':
          "import styled from '@emotion/styled'; import {Button} from '@acme/ds'; const X=styled(Button)`a:b`; export const View=<X/>;",
      },
      (root) => {
        expect(inspect(root, manifest).styled).toEqual([]);
        expect(scanWithScope(root, manifest).scope.messages.join('\n')).not.toContain(
          '@emotion/styled tagged-template',
        );
      },
    );
  });

  it('requires an established workspace entry and an eligible local Emotion factory alias', () => {
    sample(
      {
        'package.json': '{"name":"product","workspaces":["packages/*"]}',
        'tsconfig.json': JSON.stringify({
          compilerOptions: {
            paths: {
              '@acme/ds': ['./packages/system/src/index.ts'],
              '@acme/ds/*': ['./packages/system/src/*.ts'],
              '~factory': ['./factory.ts'],
              '~ignored': ['./ignored.ts'],
              '~failed': ['./failed.tsx'],
            },
          },
        }),
        'packages/system/package.json': JSON.stringify({
          name: '@acme/ds',
          exports: { '.': './src/index.ts', './other': './src/other.ts' },
        }),
        'packages/system/src/index.ts': 'export const Button = () => null;',
        'packages/system/src/other.ts': 'export const Other = () => null;',
        'factory.ts': "import emotion from '@emotion/styled'; export const styled = emotion;",
        'ignored.ts': "export {default as styled} from '@emotion/styled';",
        'failed.tsx': "export {default as styled} from '@emotion/styled'; <",
        '.dsconsumeignore': 'ignored.ts\n',
        'view.tsx': [
          "import {styled} from '~factory';",
          "import {styled as ignored} from '~ignored';",
          "import {styled as failed} from '~failed';",
          "import {Button} from '@acme/ds';",
          "import {Other} from '@acme/ds/other';",
          "import {Extra} from '@acme/ds/extra';",
          'const Known = styled(Button)`a:b`;',
          'const Blocked = styled(Other)`a:b`;',
          'const External = styled(Extra)`a:b`;',
          'const Ignored = ignored(Button)`a:b`;',
          'const Failed = failed(Button)`a:b`;',
          'export const View=<><Known/><Blocked/><External/><Ignored/><Failed/></>;',
        ].join('\n'),
      },
      (root) => {
        expect(
          inspect(root, manifest).styled.map((d) => [d.base, d.mapped, d.line, d.callers.length]),
        ).toEqual([
          ['Button', true, 7, 1],
          ['@acme/ds/extra · Extra', false, 9, 1],
        ]);
        expect(scanWithScope(root, manifest).report.totals).toMatchObject({
          dsInstances: 0,
          rawEquivalents: 0,
        });
      },
    );
  });

  it.each(['styled-components', '@acme/ds'])(
    'does not trust a locally redirected %s import',
    (redirect) => {
      sample(
        {
          'tsconfig.json': JSON.stringify({
            compilerOptions: {
              paths: { [redirect]: ['./fake.ts'] },
            },
          }),
          'fake.ts':
            'export default function styled(x: any) { return () => x; } export const Button=()=>null;',
          'view.tsx':
            "import styled from 'styled-components'; import {Button} from '@acme/ds'; const X=styled(Button)`a:b`; export const View=<X/>;",
        },
        (root) => {
          expect(inspect(root, manifest).styled).toEqual([]);
          expect(scanWithScope(root, manifest).scope.messages.join('\n')).not.toContain(
            'styled-components tagged-template',
          );
        },
      );
    },
  );
});
