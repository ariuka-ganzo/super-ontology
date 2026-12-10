import { describe, expect, it } from 'vitest';
import { flatten, mix, parseColor, withAlpha } from '../../src/renderer/src/explore/color';

describe('graph colours', () => {
  it('parses hex with and without alpha, and rgb()', () => {
    expect(parseColor('#fff')).toEqual([255, 255, 255, 1]);
    expect(parseColor('#2f6fdf80')).toEqual([47, 111, 223, 128 / 255]);
    expect(parseColor('rgba(10, 20, 30, 0.5)')).toEqual([10, 20, 30, 0.5]);
    expect(parseColor('rgb(1 2 3)')).toEqual([1, 2, 3, 1]);
  });

  it('mixes, sets alpha, and flattens translucent colours onto a background', () => {
    expect(mix('#000000', '#ffffff', 0.5)).toBe('rgba(128,128,128,1)');
    expect(withAlpha('#ff0000', 0.25)).toBe('rgba(255,0,0,0.25)');
    expect(flatten('rgba(0,0,255,0.5)', '#ffffff')).toBe('rgba(128,128,255,1)');
    expect(flatten('#00ff00', '#000000')).toBe('rgba(0,255,0,1)');
  });
});
