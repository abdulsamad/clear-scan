// Which files of the built site the service worker stores at install (ADR 46). Pure, so a unit test
// can check it; the plugin in `sw.ts` reads the files and hashes them.

/** The shell's own files outside `/assets/`: the manifest, favicons, app icons and the script that
    applies a stored theme before the first paint (ADR 56). */
const ROOT_FILES =
  /^(manifest\.webmanifest|favicon\.(ico|svg)|apple-touch-icon\.png|icon-[a-z0-9]+\.png|theme-boot\.js)$/;
/** The pdf.js data a PDF may need later (decoders, cmaps, fonts, ICC profiles), not its licenses. */
const PDFJS_DATA = /^(wasm|cmaps|standard_fonts|iccs)\/(?!LICENSE)/;

/**
 * The URL paths to precache, sorted: the page (`/`), every file Vite emitted under `/assets/`, the
 * shell's root files and the data folders of the current pdf.js (`pdfjsFolder`, e.g.
 * `/lib/pdfjs-dist@6.5.438/`). Not the OCR engine (core fetches that when it is needed and the worker
 * keeps it then) and not the language models (core caches those itself, after checking them).
 * `files` are paths relative to the build folder, with `/` separators.
 */
export function precacheList(files: readonly string[], pdfjsFolder: string): string[] {
  const pdfjs = pdfjsFolder.replace(/^\//, '');
  const paths = files.flatMap((file) => {
    if (file === 'index.html') return ['/'];
    if (file.startsWith('assets/') || ROOT_FILES.test(file)) return [`/${file}`];
    return file.startsWith(pdfjs) && PDFJS_DATA.test(file.slice(pdfjs.length)) ? [`/${file}`] : [];
  });
  return paths.sort();
}
