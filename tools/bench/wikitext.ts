// Wikisource page wikitext -> the plain text printed on the page, for ground truth
// (tools/bench/wikisource.ts). Strict: a template it doesn't know is an error, not a guess.

/** `{{tooltip|text|note}}` notes that mark the text as handwritten: not print, so not in the truth. */
const HANDWRITTEN = /written|pencil|inserted/i;

/** Arguments without a name (`offset=3em` is a setting, not text). */
const positional = (args: string[]) => args.filter((a) => !/^[\w-]+\s*=/.test(a));

/** Unwrap `{{name|...}}` templates we understand; throw on anything unexpected. */
export function expandTemplates(text: string): string {
  let previous = '';
  let t = text;
  while (t !== previous) {
    previous = t;
    t = t.replace(/\{\{([^{}]*)\}\}/g, (_, body: string) => {
      const [name = '', ...args] = body.split('|').map((s) => s.trim());
      switch (name.toLowerCase()) {
        case 'nop':
        case 'fs90/s':
        case 'fs90/e':
        case '-':
        case 'clear':
        case 'dhr': // vertical space
        case 'gap': // horizontal space
        case 'rule':
        case 'sigr': // a handwritten signature, shown as an image
          return '';
        case 'fqm': // floating (hanging) quote mark
        case 'block center':
        case 'rh': // running header: left | centre | right
          return args.filter(Boolean).join(' ');
        case 'hws': // word hyphenated across the page end: the on-page fragment
          return `${args[0] ?? ''}-`;
        case 'hwe': // remainder at the start of the page
          return args[0] ?? '';
        case 'smaller':
        case 'larger':
        case 'sc':
        case 'small-caps':
        case 'x-smaller':
          return args.join('|');
        // Layout and type size only: the text as printed.
        case 'c':
        case 'center':
        case 'left':
        case 'right':
        case 'block left':
        case 'block right':
        case 'float right':
        case 'smaller block':
        case 'x-larger':
        case 'xx-larger':
        case 'greyed':
        case 'u':
        case 'underline':
          return positional(args).join(' ');
        case 'fsx': // font size, then the text
          return positional(args).slice(1).join(' ');
        case 'sic': // as printed | as corrected
          return args[0] ?? '';
        case '...':
          return '...';
        case 'tooltip': // text | note about it
          return HANDWRITTEN.test(args[1] ?? '') ? '' : (args[0] ?? '');
        default:
          throw new Error(`unhandled template {{${name}}}`);
      }
    });
  }
  return t;
}

/** Number `#` list lines as printed (1., 2., ...): a run of them is one list. */
function numberLists(lines: string[]): string[] {
  let n = 0;
  return lines.map((line) => {
    const item = /^#\s*(.*)$/.exec(line);
    if (!item) {
      n = 0;
      return line;
    }
    n += 1;
    return `${n}. ${item[1]}`;
  });
}

export function wikitextToTruth(raw: string): { truth: string; quality: number } {
  const quality = Number(raw.match(/<pagequality level="(\d)"/)?.[1] ?? 0);
  const withoutSignatures = raw
    .replace(/<noinclude>[\s\S]*?<\/noinclude>/g, '')
    .replace(/\{\{sigr[^{}]*\}\}/gi, '');
  if (/^\{\||\[\[File:/m.test(withoutSignatures)) {
    throw new Error('page has a table or a picture: not plain text');
  }
  const blocks = [...raw.matchAll(/<noinclude>([\s\S]*?)<\/noinclude>/g)].map((m) => m[1] ?? '');
  const header = expandTemplates((blocks[0] ?? '').replace(/<pagequality[^>]*\/>/, '')).trim();
  let body = raw.replace(/<noinclude>[\s\S]*?<\/noinclude>/g, '');
  // Footnotes are printed at the foot of the page, after the text.
  const notes = [...body.matchAll(/<ref(?:\s[^>]*)?>([\s\S]*?)<\/ref>/g)].map((m) => m[1] ?? '');
  body = [body.replace(/<ref(?:\s[^>]*)?>[\s\S]*?<\/ref>/g, ''), ...notes].join('\n');
  const text = numberLists(
    expandTemplates(body.replace(/\[\[File:[^\]]*\]\]/g, ''))
      .replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, '$1') // [[target|text]] -> text
      .replace(/'''?/g, '')
      .replace(/<br\s*\/?>/g, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .split('\n')
      .map((l) => l.replace(/^:+/, '').trim()) // ':' indents poem lines
      .filter(Boolean),
  ).join('\n');
  return { truth: header ? `${header}\n${text}` : text, quality };
}
