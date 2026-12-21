export type Token = { name: string; value: string; primitive: boolean };
export type Category =
  'color' | 'spacing' | 'size' | 'typography' | 'radius' | 'shadow' | 'duration' | 'zIndex';
export type StyleValue = {
  property: string;
  value: string;
  offset: number;
  argumentOffsets?: number[];
  /** Present only for a static string on a resolved MUI sx target. */
  implicitPalette?: string;
  interpolated?: boolean;
  context: 'css' | 'scss' | 'styled' | 'sx' | 'style' | 'cssProp' | 'makeStyles' | 'className';
  kind: 'css' | 'number' | 'reference' | 'string';
};
