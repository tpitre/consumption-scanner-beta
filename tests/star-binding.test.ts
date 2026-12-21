import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { manifestSchema } from '../src/core/manifest.js';
import { inspect } from '../src/inspect.js';
import { scanWithScope } from '../src/scan.js';

const manifest = manifestSchema.parse({
  version: '1',
  packages: ['@fixture/one', '@fixture/two'],
  overrideProps: ['style'],
  components: [{ name: 'Button', export: 'Button', replaces: ['button'] }],
});
const reexport = "export { Button } from '@fixture/one';";
const second = "export { Button } from '@fixture/two';";
const alias = "import { Button as Source } from '@fixture/one'; export const Button = Source;";
const stars = "export * from './left.js'; export * from './right.js';";

type Scenario = {
  name: string;
  files: Record<string, string>;
  runtime: 'conflict' | 'one' | 'two' | 'local';
  namespace?: boolean;
};

const cases: Scenario[] = [
  {
    name: 'rejects distinct external bindings pooled under one manifest label',
    files: { 'left.js': reexport, 'right.js': second },
    runtime: 'conflict',
  },
  {
    name: 'rejects distinct local const bindings even when the function value is shared',
    files: { 'left.js': alias, 'right.js': alias },
    runtime: 'conflict',
  },
  {
    name: 'keeps an indirect diamond through a re-export of the same imported binding',
    files: {
      'base.js': reexport,
      'left.js': "export * from './base.js';",
      'right.js': "import { Button as Same } from './base.js'; export { Same as Button };",
    },
    runtime: 'one',
  },
  {
    name: 'keeps two aliases of the same local declaration',
    files: {
      'base.js':
        "import { Button as Source } from '@fixture/one'; const Local = Source; export { Local as First, Local as Second };",
      'left.js': "export { First as Button } from './base.js';",
      'right.js': "export { Second as Button } from './base.js';",
    },
    runtime: 'one',
  },
  {
    name: 'distinguishes a default value snapshot from a re-export of the imported binding',
    files: {
      'default.js': "import { Button } from '@fixture/one'; export default Button;",
      'left.js': reexport,
      'right.js': "export { default as Button } from './default.js';",
    },
    runtime: 'conflict',
  },
  {
    name: 'keeps a live default export alias of the same imported binding',
    files: {
      'default.js': "import { Button } from '@fixture/one'; export { Button as default };",
      'left.js': reexport,
      'right.js': "export { default as Button } from './default.js';",
    },
    runtime: 'one',
  },
  {
    name: 'rejects two different namespace bindings even when their selected member agrees',
    files: {
      'one.js': reexport,
      'two.js': reexport,
      'left.js': "export * as Kit from './one.js';",
      'right.js': "export * as Kit from './two.js';",
    },
    runtime: 'conflict',
    namespace: true,
  },
  {
    name: 'rejects separately declared namespace exports of the same module object',
    files: {
      'shared.js': reexport,
      'left.js': "export * as Kit from './shared.js';",
      'right.js': "export * as Kit from './shared.js';",
    },
    runtime: 'conflict',
    namespace: true,
  },
  {
    name: 'keeps two re-exports of a single shared namespace binding',
    files: {
      'shared.js': reexport,
      'namespace.js': "export * as Kit from './shared.js';",
      'left.js': "export { Kit } from './namespace.js';",
      'right.js': "export { Kit } from './namespace.js';",
    },
    runtime: 'one',
    namespace: true,
  },
  {
    name: 'keeps an explicit export that takes precedence over conflicting stars',
    files: {
      'left.js': reexport,
      'right.js': second,
      'index.js': stars + " export { Button } from './right.js';",
    },
    runtime: 'two',
  },
  {
    name: 'leaves a local explicit replacement uncredited despite a matching star',
    files: {
      'left.js': reexport,
      'index.js': "export * from './left.js'; export function Button() { return 'local'; }",
    },
    runtime: 'local',
  },
  {
    name: 'keeps a direct unambiguous design system export',
    files: { 'index.js': reexport },
    runtime: 'one',
  },
];

function writeFiles(root: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
}

describe('ES module binding identity through export stars', () => {
  it.each(cases)('$name', ({ files, runtime, namespace }) => {
    const root = mkdtempSync(join(tmpdir(), 'dsconsume-star-binding-'));
    const product = join(root, 'product');
    const exported = namespace ? 'Kit' : 'Button';
    const tag = namespace ? 'Kit.Button' : 'Button';
    const productFiles = {
      'index.js': stars,
      ...files,
      'view.jsx': `import { ${exported} } from './index.js';\nconst page=<><${tag} style={{padding:12}}/><button/></>;`,
    };
    try {
      writeFiles(root, {
        'package.json': '{"type":"module"}',
        'node_modules/@fixture/one/package.json': '{"type":"module","exports":"./index.js"}',
        'node_modules/@fixture/one/index.js': "export function Button() { return 'one'; }",
        'node_modules/@fixture/two/package.json': '{"type":"module","exports":"./index.js"}',
        'node_modules/@fixture/two/index.js': "export function Button() { return 'two'; }",
        'check.mjs': `import { ${exported} } from './product/index.js';\nconsole.log(${tag}());`,
      });
      writeFiles(product, productFiles);

      // Node links only the disposable fixture modules. No product source is executed.
      const linked = spawnSync(process.execPath, ['check.mjs'], { cwd: root, encoding: 'utf8' });
      expect(linked.error).toBeUndefined();
      if (runtime === 'conflict') {
        expect(linked.status).toBe(1);
        expect(linked.stderr).toMatch(/contains conflicting star exports/);
        expect(linked.stdout).toBe('');
      } else {
        expect(linked.status, linked.stderr).toBe(0);
        expect(linked.stdout.trim()).toBe(runtime);
      }

      const expected = runtime === 'one' || runtime === 'two' ? 1 : 0;
      const count = Object.keys(productFiles).length;
      const found = inspect(product, manifest);
      const { report, inventory } = scanWithScope(product, manifest, 1, product, true);
      expect(report.coverage).toMatchObject({
        eligibleFiles: count,
        parsedFiles: count,
        failures: [],
      });
      expect(found.coverage).toEqual(report.coverage);
      expect(found.raw).toMatchObject([{ label: 'Button', count: 1 }]);
      expect
        .soft(found.system.map(({ label, count }) => [label, count]))
        .toEqual(expected ? [['Button', 1]] : []);
      expect.soft(report.totals).toMatchObject({
        dsInstances: expected,
        rawEquivalents: 1,
        meaningfulOverrides: expected,
        adoption: { value: expected / (expected + 1) },
      });
      expect.soft(report.findings.map(({ kind, tag }) => [kind, tag])).toEqual(
        expected
          ? [
              ['override', tag],
              ['raw', 'button'],
            ]
          : [['raw', 'button']],
      );
      expect
        .soft(inventory?.sites.map(({ kind }) => kind))
        .toEqual(expected ? ['ds', 'raw'] : ['raw']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
