import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { utilityStyles } from '../src/adapters/react/utilities.js';

const utilities = {
  'p-sm': { property: 'padding', token: 'spacing.sm' },
  'bg-base': { property: 'background-color', token: '--bg-base' },
  'dark:bg-base': { property: 'background-color', token: '--bg-inverse' },
};
function scan(code: string) {
  return utilityStyles(
    ts.createSourceFile('App.tsx', code, ts.ScriptTarget.Latest, true),
    utilities,
  );
}

describe('JSX className utilities', () => {
  it('counts only configured classes and lets exact mappings take precedence over variant defaults', () => {
    const text = '<button className="p-sm hover:!p-sm dark:bg-base bg-base bg-slate-700 w-full"/>';
    expect(scan(text)).toEqual([
      {
        property: 'padding',
        value: 'tokens.spacing.sm',
        offset: text.indexOf('p-sm'),
        kind: 'reference',
        context: 'className',
      },
      {
        property: 'padding',
        value: 'tokens.spacing.sm',
        offset: text.indexOf('hover:'),
        kind: 'reference',
        context: 'className',
      },
      {
        property: 'background-color',
        value: 'tokens.--bg-inverse',
        offset: text.indexOf('dark:'),
        kind: 'reference',
        context: 'className',
      },
      {
        property: 'background-color',
        value: 'tokens.--bg-base',
        offset: text.lastIndexOf('bg-base'),
        kind: 'reference',
        context: 'className',
      },
    ]);
  });
  it('maps arbitrary utilities to inner values and preserves exact locations across variants', () => {
    const text =
      '<Field className={"bg-[#123abc] md:hover:p-[13px] [&:hover]:text-[length:1.2rem] rounded-[8px]! gap-x-[9px] z-[23]"}/>';
    const results = scan(text);
    expect(results.map((d) => [d.property, d.value])).toEqual([
      ['background-color', '#123abc'],
      ['padding', '13px'],
      ['font-size', '1.2rem'],
      ['border-radius', '8px'],
      ['column-gap', '9px'],
      ['z-index', '23'],
    ]);
    for (const item of results) {
      expect(text.slice(item.offset, item.offset + item.value.length)).toBe(item.value);
      expect(item.kind).toBe('css');
      expect(item.context).toBe('className');
    }
  });
  it('keeps only whole class fragments around template interpolations', () => {
    const text =
      '<div className={`p-sm ${base}bg-[#abc] hover:p-[${size}px] bg-base${suffix} m-[4px] ${other} w-[6rem]`}/>';
    expect(scan(text).map((d) => [d.value, d.offset])).toEqual([
      ['tokens.spacing.sm', text.indexOf('p-sm')],
      ['4px', text.indexOf('4px')],
      ['6rem', text.indexOf('6rem')],
    ]);
  });
  it('supports static branches while avoiding helper arguments, class fragments, strings and unrelated attributes', () => {
    const text =
      'const extra="p-sm"; const view=<><div className={ok ? "p-sm" : "text-[#fff]"}/><span className={active && `m-[7px]`} />' +
      '<div className={getClass("p-sm")}/><div className={"p-sm"+suffix} title="p-sm"/><div className="constructor unsupported-[50px]"/></>';
    expect(scan(text).map((d) => d.value)).toEqual(['tokens.spacing.sm', '#fff', '7px']);
  });
  it('reads complete conditional classes in template holes without counting dynamic fragments', () => {
    const text = '<div className={`p-sm ${ok ? "w-[18px]" : "bg-base"} ${ok && "p-sm"}-suffix`}/>';
    expect(scan(text).map((d) => d.value)).toEqual([
      'tokens.spacing.sm',
      '18px',
      'tokens.--bg-base',
    ]);
  });
  it('decodes arbitrary-value spaces without changing CSS variable names', () => {
    const text = '<div className="shadow-[0_4px_8px_#333] text-[color:var(--text_base)]"/>';
    expect(scan(text).map((d) => [d.property, d.value])).toEqual([
      ['box-shadow', '0 4px 8px #333'],
      ['color', 'var(--text_base)'],
    ]);
  });
});
