// The manifest's screenshots (ADR 75): Chrome drops one that breaks its rules without a word, and Android then
// shows the small install dialog.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const publicDir = join(import.meta.dirname, '../apps/web/public');
interface Screenshot {
  src: string;
  sizes: string;
  type: string;
  form_factor: string;
  label: string;
}
const { screenshots } = JSON.parse(readFileSync(join(publicDir, 'manifest.webmanifest'), 'utf8')) as {
  screenshots: Screenshot[];
};

/** Width and height from a JPEG's frame header. */
function jpegSize(jpeg: Buffer): [width: number, height: number] {
  for (let at = 2; at < jpeg.length; at += 2 + jpeg.readUInt16BE(at + 2)) {
    const marker = jpeg.readUInt16BE(at);
    if (marker === 0xffc0 || marker === 0xffc2) return [jpeg.readUInt16BE(at + 7), jpeg.readUInt16BE(at + 5)];
  }
  throw new Error('no frame header');
}

describe('manifest screenshots', () => {
  it('has two or three for phones, all in one shape', () => {
    expect(screenshots.length).toBeGreaterThanOrEqual(2);
    expect(screenshots.length).toBeLessThanOrEqual(3);
    expect(new Set(screenshots.map(({ sizes }) => sizes)).size).toBe(1);
    for (const { form_factor } of screenshots) expect(form_factor).toBe('narrow');
  });

  it.each(screenshots)('$src is the JPEG the manifest says, within what Chrome shows', (shot) => {
    const [width, height] = jpegSize(readFileSync(join(publicDir, shot.src)));
    expect(shot).toMatchObject({ sizes: `${width}x${height}`, type: 'image/jpeg' });
    expect(shot.label).not.toBe('');
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(320);
    expect(Math.max(width, height)).toBeLessThanOrEqual(3840);
    expect(height / width).toBeLessThanOrEqual(2.3);
  });
});
