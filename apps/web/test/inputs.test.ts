import { describe, expect, it } from 'vitest';
import { groupInputs, imagesLabel, inputKind, stemOf } from '../src/inputs';

const file = (name: string, type = '') => ({ name, type });

describe('inputKind', () => {
  it('knows PDFs and JPEG, PNG and WebP images by type, else by name', () => {
    expect(inputKind(file('scan.pdf'))).toBe('pdf');
    expect(inputKind(file('scan', 'application/pdf'))).toBe('pdf');
    expect(inputKind(file('photo', 'image/jpeg'))).toBe('image');
    for (const name of ['a.jpg', 'a.JPEG', 'a.png', 'a.webp']) expect(inputKind(file(name))).toBe('image');
    expect(inputKind(file('a.heic', 'image/heic'))).toBeNull();
    expect(inputKind(file('a.tiff', 'image/tiff'))).toBeNull();
    expect(inputKind(file('notes.txt', 'text/plain'))).toBeNull();
  });

  it('goes by the type first: a PDF made from images keeps the first image name', () => {
    expect(inputKind(file('IMG_1.jpg', 'application/pdf'))).toBe('pdf');
  });
});

describe('groupInputs', () => {
  it('keeps each PDF apart and makes the images one input, where the first came', () => {
    const files = [
      file('a.pdf'),
      file('IMG_10.jpg', 'image/jpeg'),
      file('notes.txt', 'text/plain'),
      file('IMG_2.png', 'image/png'),
      file('b.pdf'),
      file('IMG_1.webp', 'image/webp'),
    ];
    expect(groupInputs(files)).toEqual([
      { kind: 'pdf', file: files[0] },
      { kind: 'images', files: [files[5], files[3], files[1]] },
      { kind: 'other', file: files[2] },
      { kind: 'pdf', file: files[4] },
    ]);
  });

  it('sorts the images by name as people count, keeping the order of equal names', () => {
    const first = file('page.jpg', 'image/jpeg');
    const second = file('Page.jpg', 'image/jpeg');
    const names = (files: { name: string; type: string }[]) =>
      groupInputs(files).flatMap((input) => (input.kind === 'images' ? input.files.map((f) => f.name) : []));
    expect(names([file('scan 3.jpg'), file('scan 21.jpg'), file('scan 1.jpg')])).toEqual([
      'scan 1.jpg',
      'scan 3.jpg',
      'scan 21.jpg',
    ]);
    const [input] = groupInputs([first, second]);
    expect(input).toEqual({ kind: 'images', files: [first, second] });
  });

  it('makes nothing of nothing', () => {
    expect(groupInputs([])).toEqual([]);
  });
});

describe('imagesLabel and stemOf', () => {
  it('names a card of images by its first, and says how many more', () => {
    expect(imagesLabel([file('IMG_1.jpg')])).toBe('IMG_1.jpg');
    expect(imagesLabel([file('IMG_1.jpg'), file('IMG_2.jpg')])).toBe('IMG_1.jpg and 1 more image');
    expect(imagesLabel([file('a.png'), file('b.png'), file('c.png')])).toBe('a.png and 2 more images');
  });

  it('takes the extension off PDFs and images only', () => {
    expect(stemOf('scan.PDF')).toBe('scan');
    expect(stemOf('IMG_1.jpeg')).toBe('IMG_1');
    expect(stemOf('photo.webp')).toBe('photo');
    expect(stemOf('notes.txt')).toBe('notes.txt');
  });
});
