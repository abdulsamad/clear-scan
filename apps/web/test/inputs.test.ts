import { describe, expect, it } from 'vitest';
import { addedOf, groupInputs, imagesLabel, inputKind, rejectionText, stemOf } from '../src/inputs';

const file = (name: string, type = '') => ({ name, type });

describe('inputKind', () => {
  it('knows PDFs and JPEG, PNG and WebP images by type, else by name', () => {
    expect(inputKind(file('scan.pdf'))).toBe('pdf');
    expect(inputKind(file('scan', 'application/pdf'))).toBe('pdf');
    expect(inputKind(file('photo', 'image/jpeg'))).toBe('image');
    for (const name of ['a.jpg', 'a.JPEG', 'a.jfif', 'a.png', 'a.webp'])
      expect(inputKind(file(name))).toBe('image');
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
    expect(stemOf('photo.jfif')).toBe('photo');
    expect(stemOf('notes.txt')).toBe('notes.txt');
  });
});

describe('rejectionText', () => {
  it('tells an image of another kind from a file that is no image, with what to do', () => {
    const otherImage = 'Only JPG, PNG and WebP images can be read. Save this one as JPG or PNG and add that.';
    expect(rejectionText(file('IMG_1.heic', 'image/heic'))).toBe(otherImage);
    expect(rejectionText(file('IMG_1.HEIC'))).toBe(otherImage); // some systems give no type
    expect(rejectionText(file('scan.tif'))).toBe(otherImage);
    expect(rejectionText(file('notes.txt', 'text/plain'))).toBe('Not a PDF or an image (JPG, PNG or WebP).');
  });
});

describe('addedOf', () => {
  const sized = (name: string, size: number) => ({ name, type: '', size });

  it('describes a PDF as the file itself', () => {
    expect(addedOf({ kind: 'pdf', file: sized('scan.pdf', 2048) })).toEqual({
      name: 'scan.pdf',
      title: 'scan.pdf',
      size: 2048,
      images: 0,
    });
  });

  it('describes images by the first, how many there are and their size together', () => {
    const files = [sized('IMG_2.jpg', 100), sized('IMG_10.jpg', 50)];
    expect(addedOf({ kind: 'images', files })).toEqual({
      name: 'IMG_2.jpg and 1 more image',
      title: 'IMG_2.jpg\nIMG_10.jpg',
      size: 150,
      images: 2,
    });
    expect(addedOf({ kind: 'images', files: [sized('IMG_1.png', 7)] })).toEqual({
      name: 'IMG_1.png',
      title: 'IMG_1.png',
      size: 7,
      images: 1,
    });
  });
});
