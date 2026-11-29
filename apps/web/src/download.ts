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

function downloadIcon(): SVGSVGElement {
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
