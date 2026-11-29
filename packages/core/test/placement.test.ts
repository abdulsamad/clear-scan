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

describe('layerPlacement with a straightened (deskewed) layer', () => {
  const crop = { x: 10, y: 20, width: 600, height: 800 };

  /** Like toUserSpace, for any angle: how pdf-lib's drawPage maps a layer point. */
  function place(p: Placement, u: number, v: number): [number, number] {
    const rad = (p.rotate * Math.PI) / 180;
    return [p.x + u * Math.cos(rad) - v * Math.sin(rad), p.y + u * Math.sin(rad) + v * Math.cos(rad)];
  }
  const close = (actual: [number, number], expected: [number, number]) => {
    expect(actual[0]).toBeCloseTo(expected[0], 6);
    expect(actual[1]).toBeCloseTo(expected[1], 6);
  };

  it('turns the layer back around the page centre on an unrotated page', () => {
    // Text drawn at (72, 692) on a US Letter page, then scanned tilted 3 degrees counter-clockwise
    // around the page centre: Tesseract reads it at (72, 692) in its straightened copy.
    const page = { x: 0, y: 0, width: 612, height: 792 };
    const p = layerPlacement(page, 0, 3);
    const rad = (3 * Math.PI) / 180;
    const [dx, dy] = [72 - 306, 692 - 396];
    close(place(p, 72, 692), [
      306 + dx * Math.cos(rad) - dy * Math.sin(rad),
      396 + dx * Math.sin(rad) + dy * Math.cos(rad),
    ]);
    expect(p.rotate).toBe(3);
    expect([p.width, p.height]).toEqual([612, 792]);
  });

  // For every /Rotate: the layer is first turned by the skew around its own centre, then placed
  // exactly as an upright layer would be.
  it.each([0, 90, 180, 270])('composes the skew with /Rotate %i', (rotation) => {
    for (const skew of [-4.2, 0.4, 3]) {
      const upright = layerPlacement(crop, rotation);
      const skewed = layerPlacement(crop, rotation, skew);
      const [cx, cy] = [upright.width / 2, upright.height / 2];
      const rad = (skew * Math.PI) / 180;
      for (const [u, v] of [
        [0, 0],
        [cx, cy],
        [upright.width, 40],
        [123, upright.height],
      ] as const) {
        const [du, dv] = [u - cx, v - cy];
        const turned: [number, number] = [
          cx + du * Math.cos(rad) - dv * Math.sin(rad),
          cy + du * Math.sin(rad) + dv * Math.cos(rad),
        ];
        close(place(skewed, u, v), place(upright, ...turned));
      }
      expect(skewed.rotate).toBeCloseTo(upright.rotate + skew, 10);
    }
  });

  it('leaves the placement unchanged when nothing was straightened', () => {
    expect(layerPlacement(crop, 90, 0)).toEqual(layerPlacement(crop, 90));
  });
});
