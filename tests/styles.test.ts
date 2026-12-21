import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { reactStyles } from '../src/adapters/react/styles.js';

function extract(text: string) {
  return reactStyles(ts.createSourceFile('app.tsx', text, ts.ScriptTarget.Latest, true));
}

function values(text: string) {
  return extract(text).map((v) => [v.context, v.property, v.value, v.kind]);
}

describe('React style values', () => {
  describe('callback theme bindings', () => {
    it.each([
      ['chip', 'style={shared}'],
      ['chip', 'css={shared}'],
      ['chip', 'sx={[shared]}'],
      ['other', 'style={shared}'],
    ])('does not rebind a shared constant from %s through %s', (parameter, first) => {
      const prefix = [
        'const chip = {palette: {ink:"#222"},spacing: () => 6};',
        'const shared = {color:chip.palette.ink, padding:chip.spacing(2), margin: 7};',
      ];
      const tags = ['<Box ' + first + '/>', '<Box sx={' + parameter + ' => ({...shared})}/>'];
      for (const order of [tags, tags.slice().reverse()]) {
        const text = [...prefix, 'const view = <>' + order.join('') + '</>;'].join('\n');
        expect(extract(text).map((v) => [v.property, v.value])).toEqual([['margin', '7']]);
      }
    });

    it('distinguishes an inner shadow from values bound by the callback', () => {
      const text = [
        'const view=<Box sx={skin => {',
        ' const base = {color:skin.palette.ink, margin:skin.spacing(2)};',
        ' if (disabled) { const skin = fallback; return {color:skin.palette.ink}; }',
        ' return base;',
        '}}/>;',
      ].join('\n');
      expect(extract(text).map((v) => v.value)).toEqual(['theme.palette.ink', 'theme.spacing(2)']);
    });

    it('tracks destructured parameters and makeStyles without leaking into outer styles', () => {
      const text = [
        "import styled from '@emotion/styled';",
        "import {makeStyles} from 'tss-react/mui';",
        'const tone = local;',
        'const outside = {color:tone.palette.other};',
        'const View = styled.div(({theme: tone}) => ({...outside, color:tone.palette.ink}));',
        'const useStyles = makeStyles()((tone) => ({a:outside,b:{color:tone.palette.accent}}));',
      ].join('\n');
      expect(extract(text).map((v) => v.value)).toEqual([
        'theme.palette.ink',
        'theme.palette.accent',
      ]);
    });
  });

  it('collects direct JSX style values and ignores application data and dynamic properties', () => {
    const text = [
      "const other = { color: 'red', padding: 13 };",
      "const view = <div title='16px' data={{ margin: 5 }}",
      ' style={{ margin: -2, padding: size, width: w * 5, ...props }}',
      " sx={{ '&:hover': { color: '#abc' }, px: { xs: 2, lg: '1rem' } }}",
      ' css="border-radius: 4px; font-weight: 500;" />',
    ].join('\n');
    expect(values(text)).toEqual([
      ['style', 'margin', '-2', 'number'],
      ['sx', 'color', '#abc', 'string'],
      ['sx', 'px', '2', 'number'],
      ['sx', 'px', '1rem', 'string'],
      ['cssProp', 'border-radius', '4px', 'css'],
      ['cssProp', 'font-weight', '500', 'css'],
    ]);
    for (const { value, offset } of extract(text))
      expect(text.slice(offset, offset + value.length)).toBe(value);
  });

  it('normalizes static token references, preserving numeric spacing arguments and explicit paths', () => {
    const text = [
      '<Box sx={t=>({color:t.palette.primary.main, padding:t.spacing(1.5, 0), margin:t.spacing(gap),',
      " borderColor: tokens['colors'][500], outlineColor: ds.palette[active],",
      " fontSize: getToken('type.title'), gap: token('spacing.sm'),",
      ' width: theme?.dimensions?.size, height: designSystem.heights.small})}/>',
    ].join('\n');
    expect(extract(text).map((v) => v.value)).toEqual([
      'theme.palette.primary.main',
      'theme.spacing(1.5,0)',
      'tokens.colors.500',
      'tokens.type.title',
      'tokens.spacing.sm',
      'theme.dimensions.size',
      'designSystem.heights.small',
    ]);
    expect(extract(text).every((v) => v.kind === 'reference')).toBe(true);
  });

  it('keeps the spacing call offset and each original argument offset, including zero', () => {
    const text = '<Box sx={t => ({ padding: t.spacing(1.5, 0,\n /* end */ -2) })} />';
    expect(extract(text)).toMatchObject([
      {
        offset: text.indexOf('t.spacing'),
        value: 'theme.spacing(1.5,0,-2)',
        argumentOffsets: ['1.5', '0', '-2'].map((argument) => text.indexOf(argument)),
      },
    ]);
  });

  it('captures only theme references in MUI emphasis and timing slots', () => {
    const text = [
      "import {emphasize as enhance} from '@mui/material/styles';",
      'const view = <div sx={t=>({',
      '  backgroundColor: enhance(t.palette.background.paper, t.palette.action.hoverOpacity),',
      "  color: enhance('#ccc', .1),",
      "  transition: t.transitions.create('width', {",
      '    duration: t.transitions.duration.enteringScreen,',
      '    delay: t.transitions.duration.short,',
      '    easing: t.transitions.easing.sharp,',
      '  }),',
      "  '&:hover': { transition: t.transitions.create('width', {duration: 200}) },",
      '  margin: another(t.spacing(2)),',
      '})}/>;',
      'function local(enhance) { return <div style={{color: enhance(theme.palette.paper)}}/>; }',
    ].join('\n');
    expect(values(text)).toEqual([
      ['sx', 'backgroundColor', 'theme.palette.background.paper', 'reference'],
      ['sx', 'transitionDuration', 'theme.transitions.duration.enteringScreen', 'reference'],
      ['sx', 'transitionDelay', 'theme.transitions.duration.short', 'reference'],
    ]);
    for (const { offset } of extract(text)) expect(text.slice(offset)).toMatch(/^t\./);
  });

  it('restricts nested JSX style discovery to explicit style props inside slots', () => {
    const text = [
      'const content = <Popover data={{style: {width: 300}}} elevation={9} slotProps={{',
      '  paper: {',
      '    style: {width: `calc(${size}px - ${theme.spacing(4)})`},',
      '    data: {style: {margin: 10}}, color: "pink",',
      '  },',
      '  input: () => ({sx: {padding: 3}, css: {color: "blue"}}),',
      '}}/>;',
    ].join('\n');
    const result = extract(text);
    expect(result.filter((v) => v.kind === 'reference')).toMatchObject([
      {
        context: 'style',
        property: 'width',
        value: 'theme.spacing(4)',
        offset: text.indexOf('theme.spacing(4)'),
      },
    ]);
    expect(
      result.filter((v) => v.property !== 'width').map((v) => [v.context, v.property, v.value]),
    ).toEqual([
      ['sx', 'padding', '3'],
      ['cssProp', 'color', 'blue'],
    ]);
  });

  it('reads both conditional branches and visible object source once, even when used twice', () => {
    const text = [
      'const base = { marginLeft: 7 } as const;',
      "const view = <><Box sx={[base, active && { color: enabled ? 'red' : 'blue'}]}/>",
      "<Box sx={{...base, height: value ?? '6em'}} /></>;",
    ].join('\n');
    expect(extract(text).map((v) => v.value)).toEqual(['7', 'red', 'blue', '6em']);
  });

  it('resolves named, namespace and default styling imports without counting options or shadows', () => {
    const text = [
      "import {styled as shape} from '@mui/material/styles';",
      "import em from '@emotion/styled';",
      "import * as emotion from '@emotion/react';",
      "import {css} from './unrelated';",
      "const shot = shape('div', { color: 'red' })(({ theme: t })=>({ color: t.palette.text, margin: 3 }));",
      "const card = em.section({padding: '8px'});",
      "const outer = emotion.css({backgroundColor: 'black'});",
      "function helper(em) { return em.section({ width: '10px' }); }",
      "css({color: '#fff'});",
    ].join('\n');
    expect(values(text)).toEqual([
      ['styled', 'color', 'theme.palette.text', 'reference'],
      ['styled', 'margin', '3', 'number'],
      ['styled', 'padding', '8px', 'string'],
      ['styled', 'backgroundColor', 'black', 'string'],
    ]);
  });

  it('preserves source offsets when CSS templates mix static rules, tokens, comments and callbacks', () => {
    const text = [
      "import styled, { css } from 'styled-components';",
      'const wrap = styled.div.attrs({width: 52})`',
      '  /* margin: ${theme.spacing(3)}; */',
      '  color: ${ p => p.theme.color.brand };',
      '  padding: ${({theme}) => theme.spacing(2)}  4px;',
      '  &:hover { border-color: #fff; }',
      '  width: ${size};',
      '`;',
      'const border = css`background: ${tokens.colors.main}; margin: 8px`;',
    ].join('\n');
    const result = extract(text);
    expect(result.map((v) => [v.property, v.value])).toEqual([
      ['color', 'theme.color.brand'],
      ['padding', 'theme.spacing(2)'],
      ['padding', '4px'],
      ['border-color', '#fff'],
      ['background', 'tokens.colors.main'],
      ['margin', '8px'],
    ]);
    expect(result.map((v) => v.offset)).toEqual(
      ['p.theme.color.brand', 'theme.spacing(2)', '4px', '#fff', 'tokens.colors.main', '8px'].map(
        (s) => text.indexOf(s),
      ),
    );
  });

  it('handles nested makeStyles, an interpolated dimension and inline block returns', () => {
    const text = [
      "import {makeStyles} from 'tss-react/mui';",
      "const hook = makeStyles({name: 'test', color:'red'})((theme) => {",
      "  function ignored() { return { color:'red' }; }",
      '  return {root:{',
      "    [theme.breakpoints.up('md')]: {width: theme.dimensions.width},",
      '    height:`calc(100% - ${theme.spacing(3)})`,',
      "    ...(active && {'& a': {fontSize: 14}}),",
      '  }}',
      '});',
    ].join('\n');
    const result = extract(text);
    expect(result.map((v) => [v.context, v.property, v.value.replace(/\s+/g, ' ')])).toEqual([
      ['makeStyles', 'width', 'theme.dimensions.width'],
      ['makeStyles', 'height', 'calc(100% - )'],
      ['makeStyles', 'height', 'theme.spacing(3)'],
      ['makeStyles', 'fontSize', '14'],
    ]);
  });

  it('isolates incomplete template CSS from the next valid declaration', () => {
    const text = "import {css} from '@emotion/react'; css`div { incomplete`; css`color: blue;`;";
    expect(values(text)).toEqual([['styled', 'color', 'blue', 'css']]);
  });
});
