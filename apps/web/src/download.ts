/** What a finished file's downloads are called: "scan-ocr.pdf", "scan-ocr.txt" (ADR 45 numbers a repeated stem). */
export const outputName = (stem: string, extension: 'pdf' | 'txt') => `${stem}-ocr.${extension}`;

/** What a file saved as it is, but without its password, is called (ADR 82). */
export const unprotectedName = (stem: string) => `${stem}-no-password.pdf`;

/** How long a file saved by `saveBlob` stays reachable at its object URL: the browser reads it as the click is handled. */
const SAVE_URL_LIFETIME = 30_000;

/**
 * Save a file made in the page, as if its link had been clicked: through a temporary anchor whose
 * object URL is let go of afterwards, so a large file (a ZIP of a batch) is not held for the visit.
 */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.hidden = true;
  document.body.append(a); // Firefox ignores a click on an anchor that is not in the page
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), SAVE_URL_LIFETIME);
}

/** A download button for a file made in the page (its `href` is an object URL). */
export function downloadLink(blob: Blob, filename: string, label: string): HTMLAnchorElement {
  const a = document.createElement('a');
  a.className = 'btn';
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.append(downloadIcon(), label);
  a.setAttribute('aria-label', `Download ${label.toLowerCase()}: ${filename}`);
  return a;
}

export function downloadIcon(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [k, v] of Object.entries({
    width: '15',
    height: '15',
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '2.2',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  })) {
    svg.setAttribute(k, v);
  }
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M12 4v12M7 11l5 5 5-5M5 20h14');
  svg.append(path);
  return svg;
}
