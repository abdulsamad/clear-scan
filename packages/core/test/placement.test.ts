import { describe, expect, it } from 'vitest';
import { layerPlacement, type Placement } from '../src/graft';

/** Map a point of the displayed (rotated) layer, in layer units, into page user space. */
function toUserSpace(p: Placement, u: number, v: number): [number, number] {
  const rad = (p.rotate * Math.PI) / 180;
  const [cos, sin] = [Math.round(Math.cos(rad)), Math.round(Math.sin(rad))];
  return [p.x + u * cos - v * sin, p.y + u * sin + v * cos];
}

describe('layerPlacement', () => {
  const crop = { x: 10, y: 20, width: 600, height: 800 };

  it('is the crop box itself for unrotated pages', () => {
    expect(layerPlacement(crop, 0)).toEqual({ ...crop, rotate: 0 });
  });

  it('normalises 360, -90 and similar angles', () => {
    expect(layerPlacement(crop, 360)).toEqual(layerPlacement(crop, 0));
    expect(layerPlacement(crop, -90)).toEqual(layerPlacement(crop, 270));
  });

  // For /Rotate r, the viewer turns the page r degrees clockwise. The displayed top-left corner
  // must therefore land on the user-space corner that the rotation brings to the top-left.
  it.each([
    [0, [10, 820]], // top-left of crop box
    [90, [10, 20]], // bottom-left
    [180, [610, 20]], // bottom-right
    [270, [610, 820]], // top-right
  ] as const)('maps the displayed top-left corner correctly at %i degrees', (rotation, expected) => {
    const p = layerPlacement(crop, rotation);
    const displayedHeight = p.height;
    expect(toUserSpace(p, 0, displayedHeight)).toEqual(expected);
  });

  it('swaps width and height for quarter turns', () => {
    const p = layerPlacement(crop, 90);
    expect([p.width, p.height]).toEqual([800, 600]);
  });
});
