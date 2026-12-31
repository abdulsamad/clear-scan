// A file's name where there may be no room for all of it: its middle is cut, as its end is often what tells it
// from others ("... v12 FINAL.pdf") and a finger has no tooltip to read it in.

/** A name no longer than this is shown as one piece. */
const SHORT = 16;
const END = { min: 6, max: 13 };
const BREAK = /[\s_\-()[\]]/;
const OPENS = /[([]/;

const segmenter =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

/** `name` in two: what may be cut, and its end, from a word's start if one is near. The end is '' if short. */
export function splitName(name: string): [start: string, end: string] {
  const images = / and \S+ more images?$/.exec(name); // a card of images (inputs.ts, imagesLabel)
  if (images) return [name.slice(0, images.index), images[0]];
  const letters = segmenter ? Array.from(segmenter.segment(name), ({ segment }) => segment) : [...name];
  if (letters.length <= SHORT) return [name, ''];
  let from = letters.length - 10;
  for (let i = letters.length - END.max; i <= letters.length - END.min; i++) {
    const [before, at] = letters.slice(i - 1, i + 1) as [string, string];
    if (!BREAK.test(before) || OPENS.test(before) || (BREAK.test(at) && !OPENS.test(at))) continue;
    from = i;
    break;
  }
  return [letters.slice(0, from).join(''), letters.slice(from).join('')];
}

/** Show `name` in `el` (components.css, .job-name), read in the direction of its own script. */
export function showName(el: HTMLElement, name: string, title = name): void {
  el.dir = 'auto';
  el.title = title;
  el.replaceChildren(
    ...splitName(name)
      .filter(Boolean)
      .map((text) => Object.assign(document.createElement('span'), { textContent: text })),
  );
}
