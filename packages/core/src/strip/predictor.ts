import { PDFArray, PDFDict, PDFName, PDFNumber } from 'pdf-lib';

// pdf-lib decodes FlateDecode and LZWDecode but ignores /DecodeParms /Predictor, so a content stream
// compressed with a PNG or TIFF predictor comes back with the predictor bytes still in it (a filter
// byte before every row). Those bytes must be undone before the stream is read as operators, or the
// rewritten stream corrupts the page.

export interface Predictor {
  predictor: number;
  colors: number;
  bitsPerComponent: number;
  columns: number;
}

const FILTER = PDFName.of('Filter');
const DECODE_PARMS = PDFName.of('DecodeParms');
const PREDICTED = new Set(['/FlateDecode', '/LZWDecode']);

/**
 * The predictor a stream's last filter applies: `undefined` when there is none, `null` when there is
 * one this module cannot undo (a predictor on an earlier filter of a chain, or unknown parameters).
 */
export function predictorOf(dict: PDFDict): Predictor | null | undefined {
  const filter = dict.lookup(FILTER);
  const parms = dict.lookup(DECODE_PARMS);
  const filters = filter instanceof PDFArray ? filter.asArray().map((f) => dict.context.lookup(f)) : [filter];
  let found: Predictor | null | undefined;
  for (const [i, f] of filters.entries()) {
    const p = parms instanceof PDFArray ? parms.lookupMaybe(i, PDFDict) : parms;
    if (!(p instanceof PDFDict) || !PREDICTED.has(f?.toString() ?? '')) continue;
    const value = (key: string, fallback: number) => {
      const v = p.lookup(PDFName.of(key));
      return v instanceof PDFNumber ? v.asNumber() : fallback;
    };
    const predictor = value('Predictor', 1);
    if (predictor <= 1) continue;
    // Only the last filter's output is what we read; a predictor in the middle of a chain would have
    // to be undone between two filters, which pdf-lib's decoder gives no hook for.
    if (i !== filters.length - 1) return null;
    found = {
      predictor,
      colors: value('Colors', 1),
      bitsPerComponent: value('BitsPerComponent', 8),
      columns: value('Columns', 1),
    };
  }
  return found;
}

/** Undoes a PNG (10-15) or TIFF (2, 8 bits per component) predictor; `null` when it cannot. */
export function undoPredictor(data: Uint8Array, p: Predictor): Uint8Array | null {
  const { predictor, colors, bitsPerComponent: bpc, columns } = p;
  const valid = (n: number) => Number.isInteger(n) && n > 0;
  if (!valid(colors) || !valid(columns) || ![1, 2, 4, 8, 16].includes(bpc)) return null;
  const rowBytes = Math.ceil((colors * bpc * columns) / 8);

  if (predictor === 2) {
    if (bpc !== 8) return null;
    const out = data.slice();
    for (let row = 0; row < out.length; row += rowBytes) {
      const end = Math.min(row + rowBytes, out.length);
      for (let k = row + colors; k < end; k++) out[k] = ((out[k] ?? 0) + (out[k - colors] ?? 0)) & 0xff;
    }
    return out;
  }
  if (predictor < 10) return null;

  // PNG: every row starts with its own filter type byte (the /Predictor value is only a hint).
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const out = new Uint8Array(Math.ceil(data.length / (rowBytes + 1)) * rowBytes);
  let prev = new Uint8Array(rowBytes);
  let o = 0;
  for (let i = 0; i < data.length; i += rowBytes + 1) {
    const type = data[i];
    const row = data.subarray(i + 1, i + 1 + rowBytes);
    const cur = out.subarray(o, o + row.length);
    for (let k = 0; k < row.length; k++) {
      const left = k >= bpp ? (cur[k - bpp] ?? 0) : 0;
      const up = prev[k] ?? 0;
      const upLeft = k >= bpp ? (prev[k - bpp] ?? 0) : 0;
      let v = row[k] ?? 0;
      if (type === 1) v += left;
      else if (type === 2) v += up;
      else if (type === 3) v += (left + up) >> 1;
      else if (type === 4) v += paeth(left, up, upLeft);
      else if (type !== 0) return null;
      cur[k] = v & 0xff;
    }
    prev = cur;
    o += row.length;
  }
  return out.subarray(0, o);
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}
