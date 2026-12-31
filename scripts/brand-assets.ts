// Regenerates every brand image - favicons, app icons, web manifest and the social preview card -
// from brand.json and the logo glyph below, into apps/web/public/. Run after changing either:
// `pnpm brand:assets`. Renders with the Chromium Playwright already installs; no image dependency.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Page } from '@playwright/test';
import brand from '../brand.json' with { type: 'json' };

const out = join(import.meta.dirname, '../apps/web/public');

// ---- The mark ---------------------------------------------------------------------------------
// A scan frame around a text cursor: a picture of text goes in, selectable text comes out.
// Drawn on a 24-unit grid, centred on (12, 12).
const GLYPH = [
  'M5 9V7a2 2 0 0 1 2-2h2M15 5h2a2 2 0 0 1 2 2v2M19 15v2a2 2 0 0 1-2 2h-2M9 19H7a2 2 0 0 1-2-2v-2',
  'M12 8.5v7M10.25 8.5h3.5M10.25 15.5h3.5',
];
/** Same gradient as the header mark (tokens.css --accent-2 -> --accent). */
const TILE_TOP = '#5b8cff';
const TILE_BOTTOM = '#356ef6';
const THEME = '#356ef6';
const BACKGROUND = '#f3f4f8';

interface MarkOptions {
  /** Corner radius of the tile in grid units; 0 = full-bleed square (iOS and maskable icons). */
  radius: number;
  /** Stroke width in grid units; heavier at tiny sizes so it survives 16 px. */
  stroke: number;
  /** Glyph size relative to the tile; below 1 keeps it inside a platform's crop. */
  scale: number;
}

function markSvg({ radius, stroke, scale }: MarkOptions): string {
  const glyph = GLYPH.map((d) => `<path d="${d}"/>`).join('');
  const transform = scale === 1 ? '' : ` transform="translate(12 12) scale(${scale}) translate(-12 -12)"`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0" stop-color="${TILE_TOP}"/><stop offset="1" stop-color="${TILE_BOTTOM}"/>` +
    `</linearGradient></defs>` +
    `<rect width="24" height="24" rx="${radius}" fill="url(#g)"/>` +
    `<g fill="none" stroke="#fff" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round"${transform}>${glyph}</g>` +
    `</svg>`
  );
}

const ROUNDED: MarkOptions = { radius: 6, stroke: 2.2, scale: 1 };

// ---- Rendering ----------------------------------------------------------------------------------

async function renderPng(page: Page, html: string, width: number, height: number, transparent = true) {
  await page.setViewportSize({ width, height });
  await page.setContent(
    `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden;background:transparent}</style>${html}`,
  );
  await page.evaluate(() => document.fonts.ready);
  return page.screenshot({ omitBackground: transparent, clip: { x: 0, y: 0, width, height } });
}

const iconHtml = (svg: string, size: number) =>
  svg.replace('<svg ', `<svg width="${size}" height="${size}" style="display:block" `);

/** An .ico file holding PNG images (supported by every browser that still asks for /favicon.ico). */
function ico(images: { size: number; png: Buffer }[]): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);
  const entries: Buffer[] = [];
  let offset = 6 + images.length * 16;
  for (const { size, png } of images) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0); // width (0 means 256)
    entry.writeUInt8(size >= 256 ? 0 : size, 1); // height
    entry.writeUInt8(0, 2); // palette colours
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // colour planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += png.length;
  }
  return Buffer.concat([header, ...entries, ...images.map((image) => image.png)]);
}

// ---- Social preview card (GitHub repo preview and the site's og:image) ---------------------------

// In the home page's look (base.css, ADR 60): its marked word, and its glow over a grid of dots.
function socialHtml(): string {
  const tagline = brand.tagline.replace(brand.taglineMark, (word) => `<mark>${word}</mark>`);
  const mark = iconHtml(markSvg(ROUNDED), 64);
  const chips = ['Private - runs in your browser', '123 languages', 'Open source, MIT']
    .map((chip) => `<span class="chip">${chip}</span>`)
    .join('');
  // A scanned page: grey lines of "text", one of them selected, with the text cursor after it.
  const lines = [88, 96, 74, 92, 64, 0, 84, 96, 58, 0, 90, 80, 94, 70, 0, 86, 52]
    .map((width, i) =>
      width === 0
        ? '<i class="gap"></i>'
        : i === 7
          ? `<i class="line sel" style="width:${width}%"><b></b></i>`
          : `<i class="line" style="width:${width}%"></i>`,
    )
    .join('');
  return `
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Inter', 'Segoe UI', Roboto, sans-serif;
         background: ${BACKGROUND}; color: #111216; position: relative; -webkit-font-smoothing: antialiased; }
  .backdrop { position: absolute; inset: 0; background:
          radial-gradient(ellipse 65% 560px at 50% -40px, rgb(53 110 246 / .16), transparent) no-repeat,
          radial-gradient(rgb(17 18 22 / .09) 1.5px, transparent 1.5px) center top / 32px 32px; }
  .card { position: absolute; inset: 0; display: grid; grid-template-columns: 1fr 330px; gap: 64px;
          align-items: center; padding: 0 72px; }
  .brand { display: flex; align-items: center; gap: 16px; font-size: 34px; font-weight: 650; letter-spacing: -.01em; }
  .brand svg { border-radius: 16px; box-shadow: 0 10px 24px -8px rgb(53 110 246 / .55); }
  h1 { margin: 36px 0 0; font-size: 68px; line-height: 1.02; font-weight: 700; letter-spacing: -.035em; }
  h1 span { color: #666973; }
  h1 mark { position: relative; padding: 0 .06em; border-radius: .12em; color: ${THEME}; background: rgb(53 110 246 / .15); }
  h1 mark::before, h1 mark::after { content: ''; position: absolute; width: 12px; height: 12px; border-radius: 50%; background: ${THEME}; }
  h1 mark::before { top: -5px; left: -5px; }
  h1 mark::after { right: -5px; bottom: -5px; }
  p { margin: 22px 0 0; font-size: 25px; line-height: 1.42; color: #4b4d57; max-width: 720px; }
  .chips { display: flex; gap: 10px; margin-top: 32px; }
  .chip { padding: 9px 16px; border-radius: 999px; font-size: 19px; font-weight: 500; color: #2c2e36;
          background: rgb(255 255 255 / .7); border: 1px solid rgb(255 255 255 / .9);
          box-shadow: 0 1px 1px rgb(17 18 22 / .04), 0 6px 16px -8px rgb(17 18 22 / .18); }
  .page { position: relative; height: 440px; border-radius: 22px; padding: 48px 40px;
          background: rgb(255 255 255 / .82); border: 1px solid rgb(255 255 255 / .95);
          box-shadow: 0 1px 1px rgb(17 18 22 / .03), 0 24px 60px -20px rgb(17 18 22 / .25);
          transform: rotate(2.5deg); display: flex; flex-direction: column; gap: 13px; }
  .line { display: block; height: 14px; border-radius: 7px; background: #dfe1e8; }
  .gap { display: block; height: 10px; }
  .line.sel { position: relative; background: #dfe1e8; }
  .line.sel::before { content: ''; position: absolute; inset: -7px -6px; border-radius: 8px;
          background: rgb(53 110 246 / .22); }
  .line.sel b { position: absolute; right: -9px; top: -10px; width: 3px; height: 34px; border-radius: 2px; background: ${THEME}; }
  .corner { position: absolute; width: 34px; height: 34px; border: 4px solid ${THEME}; opacity: .9; }
  .tl { top: 16px; left: 16px; border-right: 0; border-bottom: 0; border-top-left-radius: 12px; }
  .tr { top: 16px; right: 16px; border-left: 0; border-bottom: 0; border-top-right-radius: 12px; }
  .bl { bottom: 16px; left: 16px; border-right: 0; border-top: 0; border-bottom-left-radius: 12px; }
  .br { bottom: 16px; right: 16px; border-left: 0; border-top: 0; border-bottom-right-radius: 12px; }
</style>
<i class="backdrop"></i>
<div class="card">
  <div>
    <div class="brand">${mark}${brand.name}</div>
    <h1>${tagline}<br><span>Copy, paste, done.</span></h1>
    <p>${brand.description}</p>
    <div class="chips">${chips}</div>
  </div>
  <div class="page">${lines}<i class="corner tl"></i><i class="corner tr"></i><i class="corner bl"></i><i class="corner br"></i></div>
</div>`;
}

// ---- Generate -------------------------------------------------------------------------------------

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
const write = (name: string, data: string | Buffer) => {
  writeFileSync(join(out, name), data);
  console.log(`apps/web/public/${name}`);
};

write('favicon.svg', `${markSvg(ROUNDED)}\n`);

const ico16 = await renderPng(page, iconHtml(markSvg({ ...ROUNDED, stroke: 2.6 }), 16), 16, 16);
const ico32 = await renderPng(page, iconHtml(markSvg(ROUNDED), 32), 32, 32);
write(
  'favicon.ico',
  ico([
    { size: 16, png: ico16 },
    { size: 32, png: ico32 },
  ]),
);

// iOS adds its own rounded corners and ignores transparency, so this one is a full-bleed square.
write(
  'apple-touch-icon.png',
  await renderPng(page, iconHtml(markSvg({ ...ROUNDED, radius: 0, scale: 0.86 }), 180), 180, 180, false),
);
write('icon-192.png', await renderPng(page, iconHtml(markSvg(ROUNDED), 192), 192, 192));
write('icon-512.png', await renderPng(page, iconHtml(markSvg(ROUNDED), 512), 512, 512));
// Maskable: platforms crop to a circle or squircle, so the glyph stays inside the central 80%.
write(
  'icon-mask.png',
  await renderPng(page, iconHtml(markSvg({ ...ROUNDED, radius: 0, scale: 0.78 }), 512), 512, 512, false),
);

write(
  'manifest.webmanifest',
  `${JSON.stringify(
    {
      name: brand.name,
      short_name: brand.name,
      description: brand.description,
      id: '/',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      theme_color: THEME,
      background_color: BACKGROUND,
      // "Open with" for PDFs and images once installed (ADR 46, 50); focus-existing hands the files to an
      // open window.
      file_handlers: [
        {
          action: '/',
          accept: {
            'application/pdf': ['.pdf'],
            'image/jpeg': ['.jpg', '.jpeg', '.jfif'],
            'image/png': ['.png'],
            'image/webp': ['.webp'],
          },
        },
      ],
      launch_handler: { client_mode: 'focus-existing' },
      icons: [
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/icon-mask.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
      // For Android's larger install dialog (ADR 75); made by `pnpm readme:screenshots phone`.
      screenshots: [
        ['/screenshot-start.jpg', 'Choose a scanned PDF or photos'],
        ['/screenshot-done.jpg', 'Get the same PDF back, searchable'],
        ['/screenshot-compare.jpg', 'Find any word, right on the page'],
      ].map(([src, label]) => ({
        src,
        sizes: '720x1560',
        type: 'image/jpeg',
        form_factor: 'narrow',
        label,
      })),
    },
    null,
    2,
  )}\n`,
);

write('social.png', await renderPng(page, socialHtml(), 1280, 640, false));

await browser.close();
