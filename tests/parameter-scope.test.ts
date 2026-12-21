import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { inspect } from '../src/inspect.js';
import { readManifest } from '../src/core/manifest.js';
import { scanWithScope } from '../src/scan.js';

const manifest = readManifest('fixtures/acme.json');

function check(body: string, expected: string[], direct: number, extension = 'tsx') {
  const dir = mkdtempSync(join(tmpdir(), 'dsconsume-parameter-'));
  try {
    writeFileSync(
      join(dir, 'Page.' + extension),
      [
        "import { Button } from '@acme/ds';",
        "import { Button as Local } from 'another';",
        body,
        'export const controls = [<Button/>, <button/>];',
      ].join('\n'),
    );
    const mapped = inspect(dir, manifest),
      basic = inspect(dir, '@acme/ds');
    const { report, inventory } = scanWithScope(dir, manifest, 2, dir, true);
    expect(report.coverage).toMatchObject({ eligibleFiles: 1, parsedFiles: 1 });
    expect
      .soft(basic.outside.map((r) => [r.label, r.count]))
      .toEqual([['@acme/ds · Button', direct + 1]]);
    expect
      .soft(mapped.system.map((r) => [r.label, r.count]))
      .toEqual([['Button', expected.length + 1]]);
    expect.soft(report.totals.dsInstances).toBe(expected.length + 1);
    expect.soft(report.totals.rawEquivalents).toBe(1);
    expect
      .soft(
        inventory?.sites.map((site) => {
          if (site.kind === 'raw') return 'native';
          if (!site.findingNumber) return 'clean';
          const finding = report.findings[site.findingNumber - 1];
          if (finding?.kind !== 'override') throw Error('Missing override at counted site');
          return finding.severity;
        }),
      )
      .toEqual([...expected, 'clean', 'native']);
    return inventory?.sites;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
describe('Parameter expressions use the outer binding before body functions are in scope', () => {
  it('keeps the imported tag in a deferred TSX default and the local tag in the body', () => {
    const sites = check(
      'function Page(render = () => <Button/>) { function Button(){return null} return [render(), <Button/>]; }',
      ['clean'],
      1,
    );
    expect(sites?.[0]).toMatchObject({ line: 3, column: 30 });
  });
  it('keeps the default of a destructured JSX parameter', () => {
    check(
      'function Page({save=<Button style={{width:20}}/>}={}) { function Button(){} return [save,<Button/>]; }',
      ['high'],
      1,
      'jsx',
    );
  });
  it('follows a default through two body scopes', () => {
    check(
      'function Page(run=()=>{function inner(item=()=> <Button/>){function Button(){} return item()} return inner()}){function Button(){} return run()}',
      ['clean'],
      1,
    );
  });
  it('preserves the inner scope of a default callback', () => {
    check(
      'function Page(render=()=>{function Button(){} return <Button/>}) {function Button(){} return render()}',
      [],
      0,
    );
  });
  it.each([
    'function Page(Button=Local, render=()=> <Button/>){function Button(){} return render()}',
    'function Page({Button=Local}={}, render=()=> <Button/>){function Button(){} return render()}',
    'const Page=function Button(render=()=> <Button/>){function Button(){} return render()}',
    'function Page(){function Button(){} return function inner(render=()=> <Button/>){function Button(){} return render()}}',
    'function Page(render=()=> <Button/>, Button=Local){function Button(){} return render()}',
  ])('does not cross a nearer binding in %s', (body) => {
    check(body, [], 0);
  });
  it('uses the outer style in the initializer and the local style in the body', () => {
    check(
      'const style={width:20}; function Page(render=()=> <Button style={style}/>){function style(){} return [render(),<Button style={style}/>]}',
      ['high', 'medium'],
      2,
    );
  });
  it('does not invent an override for an empty outer style', () => {
    check(
      'const style={}; function Page(render=()=> <Button style={style}/>){function style(){} return render()}',
      ['clean'],
      1,
    );
  });
  it('checks the outer registry when a default exposes it for mutation', () => {
    check(
      'const controls={Save:Button}; function update(target=controls){function controls(){} target.Save=Local} update();const view=<controls.Save/>;',
      [],
      0,
      'jsx',
    );
  });
  it('checks the escaped style when only the body declaration is local', () => {
    check(
      'const style={}; function update(target=style){function style(){} target.width=20} update();const view=<Button style={style}/>;',
      ['medium'],
      1,
      'jsx',
    );
  });
});
