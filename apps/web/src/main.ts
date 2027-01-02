import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';

import type { OcrProgress, OcrResult, PdfPreview } from '@clearscan/core';
import type { UnfinishedJob } from '@clearscan/core/resume';
import { assets, createCanvas } from './assets';
import { downloadLink, outputName, saveBlob, unprotectedName } from './download';
import {
  CONVERT_FAILED,
  IMAGES_FAILED,
  isOcrError,
  logError,
  logPageFailures,
  UNPROTECT_FAILED,
  userMessage,
} from './errors';
import { initFirstScreen } from './firstscreen';
import { initPrism } from './prism';
import { formatDuration, formatSize, pageList, pageListParts, plural } from './format';
import { type Added, addedOf, groupInputs, type Input, rejectionText, stemOf } from './inputs';
import { initInstall, readWell } from './install';
import { initLanguagePicker, languageName, openLanguagePicker, selectedLanguages } from './languages';
// Loaded with the pipeline once a file arrives, so the page itself stays small.
import { showName } from './name';
import type { Compare } from './compare';
import type { Review } from './review';
import type { CheckPlan, InspectPage, Summary } from './summary';
import { finishedTitle, titleStage, type TitleStage, workingTitle } from './tabtitle';
import { countUsed, filesUsed, offerStar } from './star';
import { initThemeToggle } from './theme';
import { createUnlock, type Unlock } from './unlock';
import { createUnprotect, type Unprotect } from './unprotect';
import { countJob } from './usage';
import { convertLabel, languageHintText, nameList, unfinishedText } from './wording';

/** The pipeline module, loaded on first use (see preload). */
type Core = typeof import('@clearscan/core');

/** What a finished file's downloads, the ZIP and the folder save are all made from (ADR 45). */
interface Outputs {
  stem: string;
  pdf: Blob;
  pdfName: string;
  text: Blob;
  textName: string;
  /** Key of the page results saved for resume, forgotten once the file is saved; null if none. */
  jobKey: string | null;
}

interface Job {
  /** The PDF: as added, or made from images (ADR 50), until then the first image (for its name). */
  file: File;
  /** What the card stands for: its name, the bytes added, how many images make its PDF (ADR 50). */
  added: Added;
  /** Images being made into `file`; null once it is made, and for a PDF. */
  building: Promise<void> | null;
  /** How many of its images are in the PDF so far, while `building`. */
  imagesAdded: number;
  el: HTMLElement;
  controller: AbortController;
  status: HTMLElement;
  detail: HTMLElement;
  bar: HTMLProgressElement;
  actions: HTMLElement;
  cancelButton: HTMLButtonElement;
  convertButton: HTMLButtonElement;
  previewButton: HTMLButtonElement;
  /** Known once the file has been opened for previewing. */
  pageCount: number | null;
  /** Set once the file is converted. */
  outputs: Outputs | null;
  /** Converted, with no page worth checking: a good moment to offer the app (ADR 75). */
  readWell: boolean;
  /**
   * The password its PDF opens with, if it needs one (ADR 53): typed into the card, kept here in this
   * tab's memory only, and dropped with the card. Never stored or sent.
   */
  password: string | null;
  /** The form asking for that password, while the card waits for it. */
  unlock: Unlock | null;
  /** The card's offer of its PDF without that password, once it has opened the file (ADR 82). */
  unprotect: Unprotect | null;
  /**
   * For the usage event (ADR 13), as a yes or no each and nothing more: whether the card was made by
   * "Convert again", and whether a try of some of its pages has finished.
   */
  again: boolean;
  tried: boolean;
}

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} is missing from index.html`);
  return el as T;
}

initThemeToggle(byId<HTMLButtonElement>('theme-toggle'));
initFirstScreen(byId('first-screen'));
initPrism();
// Early: the browser's offer can come long before a file is finished.
const offerInstall = initInstall(
  byId<HTMLButtonElement>('install'),
  byId<HTMLTemplateElement>('install-tpl'),
);

const jobsList = byId<HTMLUListElement>('jobs');
const jobTemplate = byId<HTMLTemplateElement>('job-tpl');
const hiddenWarning = byId('hidden-warn');
const fileInput = byId<HTMLInputElement>('file');
const dropZone = byId('drop');
const sampleButton = byId<HTMLButtonElement>('try-sample');
const SAMPLE_FILE = 'sample-book-1827.pdf';
const SAMPLE_LABEL = sampleButton.textContent;
const forceOcr = byId<HTMLInputElement>('force-ocr');
const batchBar = byId('batch');
const convertAllButton = byId<HTMLButtonElement>('convert-all');
const cancelBar = byId('cancel-batch');
const cancelAllButton = byId<HTMLButtonElement>('cancel-all');
const addedNote = byId('added-note');
const resultsBar = byId('results');
const zipButton = byId<HTMLButtonElement>('zip-all');
const saveButton = byId<HTMLButtonElement>('save-all');
const resultsNote = byId('results-note');

// Remember the "re-read pages with text" choice per browser.
try {
  forceOcr.checked = localStorage.getItem('ocr-force') === '1';
} catch {
  // storage unavailable: default off
}
forceOcr.addEventListener('change', () => {
  previewing?.review?.invalidate();
  renderUnfinished(); // "turn on ... to continue" depends on it
  try {
    localStorage.setItem('ocr-force', forceOcr.checked ? '1' : '0');
  } catch {
    // not persisted; still applies to this visit
  }
});

/** Files waiting for the visitor to try a few pages or convert them, in the order they were added. */
const ready = new Set<Job>();
const queue: Job[] = [];
/** The file converting now: it has left the queue. */
let current: Job | null = null;
let running = false;
let wakeLock: WakeLockSentinel | null = null;

// --- Input -------------------------------------------------------------------

fileInput.addEventListener('change', () => {
  if (fileInput.files) addFiles([...fileInput.files]);
  fileInput.value = '';
});

// Files can be dropped anywhere on the page (ADR 61), but not behind an open dialog.
/**
 * What of the page's own is being dragged, such as a page's picture: not a file to add. If it is removed
 * from the page meanwhile, `dragend` never gets here, so it only counts while it is still there.
 */
let ownDrag: Node | null = null;
addEventListener('dragstart', (event) => (ownDrag = event.target as Node));
addEventListener('dragend', () => (ownDrag = null));

function takesDrop({ dataTransfer }: DragEvent): boolean {
  if (ownDrag?.isConnected || document.querySelector('dialog[open]')) return false;
  return !!dataTransfer?.types.includes('Files');
}
function showDropTarget(on: boolean): void {
  document.body.classList.toggle('dropping', on);
}
for (const type of ['dragenter', 'dragover'] as const) {
  addEventListener(type, (event) => {
    // Even a drop that isn't taken must not navigate away and lose running work.
    event.preventDefault();
    const takes = takesDrop(event);
    if (event.dataTransfer) event.dataTransfer.dropEffect = takes ? 'copy' : 'none';
    showDropTarget(takes);
  });
}
addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) showDropTarget(false); // left the window, not just one element for the next
});
addEventListener('drop', (event) => {
  event.preventDefault();
  showDropTarget(false);
  if (event.dataTransfer && takesDrop(event)) addFiles([...event.dataTransfer.files]);
});
dropZone.addEventListener('animationend', (event) => {
  if (event.target === dropZone) dropZone.classList.remove('absorb');
});

// "Try a sample" (ADR 63): three scanned pages from this site, added as a dropped file is.
sampleButton.addEventListener('click', () => {
  if (sampleButton.getAttribute('aria-disabled') === 'true') return;
  sampleButton.setAttribute('aria-disabled', 'true'); // not `disabled`, which would drop keyboard focus
  sampleButton.textContent = 'Opening the sample';
  fetch(`/${SAMPLE_FILE}`)
    .then(async (response) => {
      if (!response.ok) throw new Error(`${SAMPLE_FILE}: ${response.status}`);
      const file = new File([await response.arrayBuffer()], SAMPLE_FILE, { type: 'application/pdf' });
      addFiles([file], { ...addedOf({ kind: 'pdf', file }), sample: true });
      sampleButton.textContent = SAMPLE_LABEL;
    })
    .catch((error: unknown) => {
      logError(error);
      sampleButton.textContent = "Couldn't open the sample. Try again";
    })
    .finally(() => sampleButton.removeAttribute('aria-disabled'));
});

/** At the foot of the converted sample's card: the scan as it was, to check in any PDF reader. */
function sampleNote(): HTMLElement {
  const link = document.createElement('a');
  link.className = 'link accent';
  link.href = `/${SAMPLE_FILE}`;
  link.download = SAMPLE_FILE;
  // Says what it is not, so nobody takes it for the result.
  link.textContent = 'Download original PDF (as it was, not converted)';
  const note = document.createElement('p');
  note.className = 'job-note';
  note.append('Still not convinced? ', link, ', then compare and verify it yourself.');
  return note;
}

// PDFs and images opened from the file manager ("Open with" ClearScan, once installed; ADR 46, 50) arrive
// through launchQueue, which TypeScript's DOM types don't know yet, and are added as a drop is. The
// manifest's launch_handler hands them to a window that is already open, mid-conversion or not.
interface LaunchParams {
  readonly files: readonly { getFile(): Promise<File> }[];
}
interface LaunchQueue {
  setConsumer(consumer: (params: LaunchParams) => void): void;
}

/** Turn what the OS opened us with into files, skipping any that can't be read any more. */
function openLaunchedFiles({ files }: LaunchParams): void {
  void Promise.allSettled(files.map((handle) => handle.getFile())).then((results) => {
    const opened = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    if (opened.length) addFiles(opened);
  });
}
if ('launchQueue' in window) (window.launchQueue as LaunchQueue).setConsumer(openLaunchedFiles);

/** Add files as cards. `again`: what the one file stands for, for a card's PDF added again or the sample. */
function addFiles(files: readonly File[], again?: Added): void {
  if (!files.length) return;
  absorb();
  const added: HTMLElement[] = [];
  let first: Job | null = null;
  // Each PDF is a card; the images among the files make one card together (ADR 50).
  const inputs = groupInputs(files);
  for (const [index, input] of inputs.entries()) {
    const file = input.kind === 'images' ? (input.files[0] as File) : input.file;
    const job = createJob(file, index, again ?? addedOf(input), again !== undefined);
    added.push(job.el);
    if (input.kind === 'other') {
      setState(job, 'error', rejectionText(input.file));
      continue;
    }
    if (input.kind === 'images') buildFromImages(job, input.files);
    ready.add(job);
    first ??= job;
  }
  updateBatch();
  showArrivals(added);
  announceAdded(files, inputs);
  // Show the pages of the first new file straight away, unless another file is being looked at or
  // converted (each open preview holds two copies of its file); the others open on request.
  if (first && !previewing && !checking && !running) void showPreview(first);
}

/** The last card's images being made into a PDF: cards take turns, each holding its images and PDF. */
let builds: Promise<unknown> = Promise.resolve();

/**
 * Make one PDF of a card's images (ADR 50), in the background from the moment they are added, so it is
 * usually there by the time the visitor looks at the pages or converts (which wait for it). The pages
 * are the images' own pixels, the right way up.
 */
function buildFromImages(job: Job, images: readonly File[]): void {
  const turn = builds;
  const building = (async () => {
    await turn;
    job.controller.signal.throwIfAborted(); // removed while it waited its turn
    const core = await import('@clearscan/core');
    const files = [];
    for (const image of images)
      files.push({ name: image.name, bytes: new Uint8Array(await image.arrayBuffer()) });
    const pdf = await core.imagesToPdf(files, {
      createCanvas,
      signal: job.controller.signal,
      onProgress: (done) => {
        job.imagesAdded = done;
        showBuilding(job);
      },
    });
    // Named as the first image, as the downloads are ("IMG_1-ocr.pdf"). Progress saved for an
    // unfinished job (ADR 47) is kept with the card's name ("IMG_1.jpg and 2 more images").
    job.file = new File([pdf as Uint8Array<ArrayBuffer>], job.file.name, { type: 'application/pdf' });
  })();
  job.building = building;
  builds = building.catch(() => {});
  building.then(
    () => {
      if (job.building === building) job.building = null;
    },
    (error: unknown) => {
      // Converting, or its pages are opening: those say what went wrong. Removed: nobody to tell.
      if (!ready.has(job) || previewing?.job === job) return;
      logError(error);
      failReady(job, userMessage(error, IMAGES_FAILED));
    },
  );
}

/**
 * While a card's images are being made into its PDF and something waits for it (its pages opening,
 * or its conversion), say how far that has got. A card that only sits ready says it is ready: what
 * the visitor does next waits for the PDF.
 */
function showBuilding(job: Job): void {
  const waiting = current === job || (previewing?.job === job && !previewing.opening);
  if (!job.building || !waiting) return;
  const { images } = job.added;
  const image = Math.min(job.imagesAdded + 1, images);
  job.status.textContent = `Making the PDF - image ${image.toLocaleString()} of ${images.toLocaleString()}`;
}

/** Play the drop zone's "took the files" press (restarting it if one is still playing). */
function absorb(): void {
  dropZone.classList.remove('absorb');
  void dropZone.offsetWidth; // restart the animation
  dropZone.classList.add('absorb');
}

// --- Where added files went (ADR 41) ------------------------------------------------------------

/** Watches the cards of the latest drop until each has been on screen once. */
let arrivals: IntersectionObserver | null = null;
/** The first card of the latest drop, and what the page scrolled to show it, until its pages open. */
let arrival: { card: HTMLElement; target: HTMLElement } | null = null;
// Once the visitor scrolls, clicks or types, the page no longer scrolls on its own (settleArrival).
for (const type of ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const) {
  addEventListener(type, () => (arrival = null), { capture: true, passive: true });
}

/**
 * Show where a drop's cards went. The list sits below the drop zone, often past the bottom of the
 * window, and new cards join its end. Unless the first one already starts in the upper half of the
 * window, with room below for its pages to open, the page scrolls it near the top: together with
 * "Convert all files" when that sits above it and both fit. Each card glows once on screen.
 */
function showArrivals(cards: HTMLElement[]): void {
  const [first] = cards;
  if (!first) return;
  const half = innerHeight / 2;
  const top = pageTop(first) - scrollY;
  // (Below the first card when that one can't be read and the waiting files come after it.)
  const above = batchBar.hidden ? -1 : top - (pageTop(batchBar) - scrollY);
  // Kept also when it needs no scrolling yet: it grows as its pages open (settleArrival).
  arrival = { card: first, target: above >= 0 && above <= half ? batchBar : first };
  const { target } = arrival;
  if (pageTop(target) - scrollY < topMargin(target) || top > half) scrollNearTop(target);
  arrivals?.disconnect();
  const unseen = new Set<Element>(cards);
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        unseen.delete(entry.target);
        entry.target.classList.add('fresh');
      }
      if (!unseen.size) observer.disconnect();
    },
    // On screen: above the lowest quarter of the window, so a card glows where the eye is.
    { rootMargin: '0px 0px -25% 0px' },
  );
  for (const card of cards) observer.observe(card);
  arrivals = observer;
}

/**
 * Once a card just added has opened its pages, scroll to it (again) if it now runs past the bottom: it
 * was shorter before, or the page below it was too short to bring it near the top.
 * Not if the visitor has scrolled, clicked or typed in the meantime.
 */
function settleArrival(card: HTMLElement): void {
  if (arrival?.card !== card) return;
  const { target } = arrival;
  arrival = null;
  const margin = parseFloat(getComputedStyle(card).scrollMarginBottom) || 0;
  if (pageTop(card) + card.offsetHeight + margin - scrollY > innerHeight) scrollNearTop(target);
}

/** Scroll `el` to just under the top bar: gliding, or at once under reduced motion. */
function scrollNearTop(el: HTMLElement): void {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  scrollTo({ top: pageTop(el) - topMargin(el), behavior: reduced ? 'instant' : 'smooth' });
}

/** The room `el` needs above it to be seen whole: the top bar, which covers the page, and its scroll margin. */
function topMargin(el: HTMLElement): number {
  return (
    (parseFloat(getComputedStyle(el).scrollMarginTop) || 0) +
    (parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0)
  );
}

/**
 * How far down the page `el` is laid out. Unlike `getBoundingClientRect` and `scrollIntoView`, it leaves
 * transforms out: a card still gliding to its place (firstscreen.ts) is taken to be there already.
 */
function pageTop(el: HTMLElement): number {
  let top = el.offsetTop;
  for (let parent = el.offsetParent; parent instanceof HTMLElement; parent = parent.offsetParent)
    top += parent.offsetTop + parent.clientTop;
  return top;
}

let announceTimer: ReturnType<typeof setTimeout> | undefined;

/** Tell screen readers what a drop added: its cards arrive with their status already set, unannounced. */
function announceAdded(files: readonly File[], inputs: readonly Input<File>[]): void {
  const [only] = files;
  const count = files.length;
  let added = count === 1 && only ? `Added ${only.name}.` : `Added ${plural(count, 'file')}.`;
  const images = inputs.find((input) => input.kind === 'images');
  if (images && images.files.length > 1)
    added += ` ${images.files.length.toLocaleString()} images make one PDF.`;
  const others = inputs.filter((input) => input.kind === 'other');
  const [other] = others;
  const rejected = !other
    ? ''
    : count === 1
      ? ` ${rejectionText(other.file)}`
      : ` ${others.length.toLocaleString()} can't be read.`;
  // Emptied first and filled a moment later, so the same words twice in a row are read out again.
  addedNote.textContent = '';
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => (addedNote.textContent = added + rejected), 100);
}

// --- Jobs --------------------------------------------------------------------

/** Cards from one drop cascade in; past this many the rest arrive together. */
const MAX_STAGGER = 6;

/**
 * A card for `file`: a PDF, or the first of the images it stands for until they are made into one.
 * `again`: made by "Convert again", for a file that already has a card.
 */
function createJob(file: File, batchIndex: number, added: Added, again: boolean): Job {
  const el = jobTemplate.content.firstElementChild?.cloneNode(true) as HTMLElement;
  el.style.setProperty('--i', String(Math.min(batchIndex, MAX_STAGGER)));
  const q = <T extends Element>(selector: string) => el.querySelector(selector) as T;
  const name = q<HTMLElement>('.job-name');
  showName(name, added.name, added.title);
  q<HTMLElement>('.job-meta').textContent = formatSize(added.size);

  const job: Job = {
    file,
    added,
    building: null,
    imagesAdded: 0,
    el,
    controller: new AbortController(),
    status: q('.job-status'),
    detail: q('.job-detail'),
    bar: q('progress'),
    actions: q('.actions'),
    cancelButton: q('.cancel'),
    convertButton: q('.convert'),
    previewButton: q('.preview'),
    pageCount: added.images || null, // a page per image
    outputs: null,
    readWell: false,
    password: null,
    unlock: null,
    unprotect: null,
    again,
    tried: false,
  };
  job.bar.setAttribute('aria-label', `Progress for ${added.name}`);
  job.bar.value = 0;
  el.classList.add('ready');
  job.cancelButton.textContent = 'Remove';
  el.addEventListener('animationend', (event) => {
    if (event.animationName === 'glow') el.classList.remove('fresh'); // it glows once (showArrivals)
  });
  showReady(job);
  job.convertButton.addEventListener('click', () => convert([job]));
  job.previewButton.addEventListener('click', () => void showPreview(job, true));
  job.cancelButton.addEventListener('click', () => cancelJob(job));
  jobsList.append(el);
  return job;
}

/** Element-scoped view transitions (Chromium 147+); not in TypeScript's DOM types yet. */
type ScopedTransitions = { startViewTransition(update: () => void): ViewTransition };
const scopedTransitions = 'startViewTransition' in Element.prototype;

/**
 * Apply a change that reshapes a card (it finished, failed or was cancelled). Where supported, the
 * card's parts glide to their new places; elsewhere the change is simply applied. Scoped to the card,
 * so the rest of the page stays interactive and other cards can transition at the same time. Settles
 * once the change is in place, with the card at its new size: during the update it keeps its old one.
 */
function reshape(job: Job, update: () => void): Promise<void> {
  if (!scopedTransitions) {
    update();
    return Promise.resolve();
  }
  const transition = (job.el as unknown as ScopedTransitions).startViewTransition(update);
  transition.ready.catch(() => {}); // skipped (e.g. a newer change on the same card): nothing to do
  return transition.updateCallbackDone.catch(() => {});
}

/** The list's own transition while one runs (moveCards); its cards are named only for that. */
let listTransition: ViewTransition | null = null;

/**
 * Apply a change that takes a card out of the list. Where supported, the card fades out and the
 * cards below glide up into its place; elsewhere the change is simply applied. Scoped to the list,
 * so the rest of the page stays interactive.
 */
function moveCards(update: () => void): void {
  if (!scopedTransitions) return update();
  jobsList.toggleAttribute('data-moving', true); // names the cards (components.css)
  const transition = (jobsList as unknown as ScopedTransitions).startViewTransition(update);
  listTransition = transition;
  transition.ready.catch(() => {}); // skipped (e.g. the list emptied): the update still ran
  const done = () => {
    if (listTransition !== transition) return; // a newer one took over and clears up after itself
    listTransition = null;
    jobsList.removeAttribute('data-moving');
  };
  transition.finished.then(done, done);
}

function setState(job: Job, state: 'done' | 'error' | 'cancelled', text: string): void {
  stopAsking(job);
  job.unprotect?.retire();
  job.el.classList.remove('ready', 'done', 'error', 'cancelled');
  job.el.classList.add(state);
  job.status.textContent = text;
  showDetail(job, ''); // a line meant for the work in progress (e.g. "Progress is saved") no longer applies
  job.cancelButton.remove();
  job.convertButton.remove();
  job.previewButton.remove();
}

/** fraction 0-1, or null for "working, amount unknown" (indeterminate). */
function setProgress(job: Job, fraction: number | null): void {
  if (fraction === null) job.bar.removeAttribute('value');
  else job.bar.value = fraction;
}

// --- Before converting: preview, try a few pages, convert ---------------------------------------

interface Previewing {
  job: Job;
  /** Set while the file is being opened; `preview` once it is. */
  opening: Promise<PdfPreview> | null;
  preview: PdfPreview | null;
  review: Review | null;
  abort: AbortController;
}
/** The one card whose file is open for previewing: each open preview holds two copies of the file. */
let previewing: Previewing | null = null;
/** Trying pages first is offered from this many: a shorter file converts about as fast as a try (ADR 64). */
const TRY_FROM = 6;
/** Settles once every closed preview has let go of its file (one still opening is closed when open). */
let released: Promise<unknown> = Promise.resolve();

function showReady(job: Job): void {
  const pages = job.pageCount;
  // Images made into one PDF say so here too: on a phone the card's name is cut before "and 2 more".
  const { images } = job.added;
  job.status.textContent =
    images > 1
      ? `Ready - one PDF of ${images.toLocaleString()} images`
      : pages === null
        ? 'Ready'
        : `Ready - ${plural(pages, 'page')}`;
  job.convertButton.textContent = pages === null ? 'Convert' : convertLabel(pages).join('');
  job.previewButton.hidden = previewing?.job === job || (pages !== null && pages < TRY_FROM);
  showDetail(job, '');
}

/**
 * Open a card's file: how many pages it has, whether it can be read at all, and, from TRY_FROM pages, the
 * pages to try. `asked`: the visitor pressed "Try pages", on a card whose length wasn't known yet, and
 * gets them for a file of any length.
 */
async function showPreview(job: Job, asked = false): Promise<void> {
  // A card asking for its password opens with the one typed, and is ready only once it has opened.
  if (previewing?.job === job || !(ready.has(job) || job.unlock)) return;
  closePreview();
  closeCheck(); // one file's pages at a time (ADR 44)
  const current: Previewing = {
    job,
    opening: null,
    preview: null,
    review: null,
    abort: new AbortController(),
  };
  previewing = current;
  // The button is about to hide; keep keyboard focus on the card.
  if (document.activeElement === job.previewButton) job.convertButton.focus({ preventScroll: true });
  job.previewButton.hidden = true;
  job.status.textContent = 'Opening PDF';
  showBuilding(job); // or, while its images are still being made into one PDF, how far that is
  let preview: PdfPreview;
  let views: typeof import('./review');
  let core: Core;
  try {
    let review: typeof views;
    [core, review] = await Promise.all([import('@clearscan/core'), import('./review')]);
    views = review;
    if (job.building) {
      try {
        await job.building;
      } catch (error) {
        // The images can't be made into a PDF, so there is nothing to show or convert. (Closed
        // meanwhile: the build's own handler or the conversion says so.)
        if (previewing !== current) return;
        logError(error);
        previewing = null;
        failReady(job, userMessage(error, IMAGES_FAILED));
        return;
      }
      if (previewing === current) job.status.textContent = 'Opening PDF';
    }
    const bytes = new Uint8Array(await job.file.arrayBuffer());
    if (previewing !== current) return; // closed before it started opening
    current.opening = core.openPreview(bytes, {
      assets,
      createCanvas,
      signal: current.abort.signal,
      password: job.password ?? undefined,
    });
    preview = await current.opening;
  } catch (error) {
    if (previewing !== current) return; // closed meanwhile; closePreview let go of it
    // A file that needs a password asks for it (ADR 53).
    if (needsPassword(error)) {
      previewing = null;
      askForPassword(job, error.code === 'wrong-password');
      return;
    }
    logError(error);
    // Only a problem with the file itself (encrypted, unreadable) ends here for good. Anything else -
    // offline, a site update since the page loaded - leaves it ready to convert or to try again.
    if (!isOcrError(error)) {
      passwordTaken(job); // unchecked, if it was asking: converting checks it
      closePreview();
      showDetail(job, "Couldn't show this file's pages, but it can still be converted.");
      return;
    }
    previewing = null;
    failReady(job, error.message);
    return;
  }
  if (previewing !== current) return; // closed while opening; closePreview closes it
  current.preview = preview;
  let review: Review | null = null;
  try {
    if (asked || preview.pageCount >= TRY_FROM)
      review = views.createReview({
        preview,
        stem: stem(job.file),
        workers: () => sampleWorkers(core),
        convert: () => convert([job]),
        runSample: async (pdf, onProgress, signal) => {
          const result = await runSample(pdf, onProgress, signal, job.password);
          job.tried = true; // all the conversion's usage event says of a try (ADR 13)
          return result;
        },
      });
  } catch (error) {
    console.error(error); // the file itself opened fine, so it can still be converted
    passwordTaken(job);
    closePreview();
    showDetail(job, "Couldn't show this file's pages, but it can still be converted.");
    return;
  }
  current.review = review;
  job.pageCount = preview.pageCount;
  void reshape(job, () => {
    if (previewing !== current) return; // closed in the frame before this ran
    const hadFocus = job.unlock?.element.contains(document.activeElement) ?? false;
    passwordTaken(job); // its password opened it
    offerCopy(job, preview.signed);
    if (review) {
      job.actions.before(review.element);
      showReady(job);
    } else closePreview(); // nothing to try: it lets go of the file, and the card is ready
    if (hadFocus) job.convertButton.focus({ preventScroll: true });
  }).then(() => settleArrival(job.el));
}

/** Whether an error is a file asking for its password, or saying the one given is wrong (ADR 53). */
const needsPassword = (error: unknown): error is Error & { code: 'password' | 'wrong-password' } =>
  isOcrError(error) && (error.code === 'password' || error.code === 'wrong-password');

/**
 * A card whose file needs a password to open asks for it, in place of its buttons, and leaves the
 * ready files until the password opens it (ADR 53). `wrong`: the one just tried didn't.
 */
function askForPassword(job: Job, wrong: boolean): void {
  ready.delete(job);
  updateBatch();
  job.unprotect?.retire();
  const tried = job.password;
  job.password = null;
  // What is wrong shows under the field (unlock.ts); the status says what the card waits for.
  if (job.unlock) {
    job.status.textContent = 'Needs a password';
    job.unlock.busy(false);
    if (wrong) job.unlock.wrong();
    return;
  }
  const unlock = createUnlock(job.added.name, (password) => openWithPassword(job, password));
  job.unlock = unlock;
  const hadFocus = job.el.contains(document.activeElement);
  void reshape(job, () => {
    job.el.classList.add('ready', 'locked');
    job.status.textContent = 'Needs a password';
    showDetail(job, '');
    setProgress(job, 0);
    // Back from converting, which took its buttons out of the card.
    if (!job.convertButton.isConnected) job.actions.prepend(job.convertButton, job.previewButton);
    job.convertButton.hidden = job.previewButton.hidden = true;
    job.cancelButton.textContent = 'Remove';
    job.actions.before(unlock.element);
    // Asked again when converting reached it with a password that turned out wrong: that one is back.
    if (wrong && tried) unlock.wrong(tried);
    if (hadFocus) unlock.focus();
  });
}

/**
 * Open a card's file with the password typed: its pages show, and it is ready to convert. Until then it
 * stays out of the ready files, so nothing moves under the field while the password is checked.
 */
function openWithPassword(job: Job, password: string): void {
  job.password = password;
  job.unlock?.busy(true);
  void showPreview(job);
}

/** A card that was asking takes the password typed: it stops asking and is ready, in its place. */
function passwordTaken(job: Job): void {
  if (!job.unlock) return;
  stopAsking(job);
  // The ready files keep the order of the list (see updateBatch).
  const files = [...ready, job].sort((a, b) =>
    a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
  );
  ready.clear();
  for (const file of files) ready.add(file);
  updateBatch();
}

/** The card stops asking for a password: its file opened, or it went on without (an error). */
function stopAsking(job: Job): void {
  if (!job.unlock) return;
  job.unlock.element.remove();
  job.unlock = null;
  job.el.classList.remove('locked');
  job.convertButton.hidden = false;
}

// --- Without the password (ADR 82) ---------------------------------------------------------------

/** Once a card's password has opened its file: offer the same file without it, under the buttons. */
function offerCopy(job: Job, signed: boolean): void {
  const { password } = job;
  if (!password || job.unprotect?.element.isConnected) return;
  job.unprotect = createUnprotect({
    name: job.added.name,
    note:
      'Only want the password gone? This saves a copy as it is. Anyone who has the copy can open, print, copy and change it.' +
      (signed ? " This PDF is digitally signed: a new copy won't have a valid signature." : ''),
    label: 'Download without password',
    downloads: true,
    run: async () => {
      try {
        const pdf = await withoutPassword(job.file, password);
        // Removed meanwhile: nobody is waiting for it. (Converting, or cancelled: it was still asked for.)
        if (!job.el.isConnected) return { text: '' };
        const name = unprotectedName(stem(job.file));
        saveBlob(pdf, name);
        return { text: `Downloaded ${name}.` };
      } catch (error) {
        logError(error);
        return { text: userMessage(error, UNPROTECT_FAILED), error: true };
      }
    },
  });
  job.actions.after(job.unprotect.element);
}

/**
 * On a finished card, whose searchable PDF has its file's password: take it off that PDF, without
 * converting again. Every way to save the PDF uses the new one from then on. `note` says what the
 * downloads need; `link` is the PDF's.
 */
function offerRemoval(job: Job, outputs: Outputs, link: HTMLAnchorElement, note: HTMLElement): void {
  const { password } = job;
  if (!password) return;
  const offer = createUnprotect({
    name: job.added.name,
    note: "Don't need the password? Without it, anyone who has the searchable PDF can open, print, copy and change it.",
    label: 'Remove the password',
    downloads: false,
    run: async () => {
      try {
        const pdf = await withoutPassword(outputs.pdf, password);
        outputs.pdf = pdf;
        URL.revokeObjectURL(link.href);
        link.href = URL.createObjectURL(pdf);
        note.textContent = 'Neither file has a password: anyone who has them can open them.';
        // Downloaded before: this one hasn't been, so leaving asks first again.
        const downloaded = !untaken.has(job);
        if (downloaded) {
          untaken.add(job);
          link.addEventListener('click', () => taken([job]), { once: true });
        }
        // The button goes: keyboard focus moves to what comes next.
        if (offer.element.contains(document.activeElement)) link.focus({ preventScroll: true });
        return {
          text: `Password removed. Download the searchable PDF${downloaded ? ' again' : ''} to get it without one.`,
          finished: true,
        };
      } catch (error) {
        logError(error);
        return { text: userMessage(error, UNPROTECT_FAILED), error: true };
      }
    },
  });
  job.unprotect = offer;
  job.actions.after(offer.element);
}

/**
 * A PDF without its password. One at a time, and a conversion started meanwhile waits for it (as for a
 * closing preview): each holds the whole file, twice.
 */
function withoutPassword(file: Blob, password: string): Promise<Blob> {
  const turn = released;
  const work = (async () => {
    await turn;
    const { removePassword } = await import('@clearscan/core');
    const pdf = await removePassword(new Uint8Array(await file.arrayBuffer()), password);
    return new Blob([pdf as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
  })();
  released = work.catch(() => {});
  return work;
}

/** A ready card's file can't be used after all: it leaves the ready files and says why. */
function failReady(job: Job, message: string): void {
  ready.delete(job);
  updateBatch();
  const hadFocus = job.el.contains(document.activeElement);
  reshape(job, () => {
    setState(job, 'error', message);
    // Its buttons are gone: keep keyboard focus on the card.
    if (hadFocus) {
      job.el.tabIndex = -1;
      job.el.focus({ preventScroll: true });
    }
  });
}

function closePreview(): void {
  if (!previewing) return;
  const { job, opening, preview, review, abort } = previewing;
  previewing = null;
  abort.abort();
  review?.dispose();
  review?.element.remove();
  // Still opening: let go of it once it is open (an aborted open keeps nothing).
  const release = preview ? preview.close() : (opening?.then((p) => p.close()) ?? Promise.resolve());
  released = Promise.all([released, release.catch(() => {})]);
  if (ready.has(job)) showReady(job);
  // Closed while opening with a password typed (another file's pages opened): it asks again, with
  // what was typed still in the field, the password unchecked.
  if (job.unlock) {
    job.password = null;
    job.status.textContent = 'Needs a password';
    job.unlock.busy(false);
  }
}

/** OCR workers a try uses. Beside a running conversion, one: a try should barely slow it down. */
const sampleWorkers = (core: Core) => (running ? 1 : core.defaultWorkerCount());

/**
 * Try OCR on some pages: the normal pipeline on a small PDF, never saved for resume. It sends no usage
 * event; the conversion's own says only that a try came first (ADR 13).
 */
async function runSample(
  pdf: Uint8Array,
  onProgress: (progress: OcrProgress) => void,
  signal: AbortSignal,
  password: string | null,
): Promise<OcrResult> {
  const core = await import('@clearscan/core');
  const result = await core.ocrPdf(pdf, {
    assets,
    createCanvas,
    onProgress,
    signal,
    languages: selectedLanguages(),
    forceOcr: forceOcr.checked,
    resume: false,
    workers: sampleWorkers(core),
    password: password ?? undefined, // a sample keeps its file's password
  });
  logPageFailures(result.failures);
  return result;
}

function convert(jobs: Job[]): void {
  const focused =
    jobs.some((job) => job.el.contains(document.activeElement)) || batchBar.contains(document.activeElement);
  const first = jobs.find((job) => ready.has(job));
  for (const job of jobs) {
    if (!ready.delete(job)) continue;
    if (previewing?.job === job) closePreview();
    // Applied now, not in a view transition (which runs a frame later and could overwrite the
    // first progress the queue reports).
    job.el.classList.remove('ready');
    job.convertButton.remove();
    job.previewButton.remove();
    job.unprotect?.retire();
    job.cancelButton.textContent = 'Cancel';
    job.status.textContent = 'Waiting';
    showDetail(job, '');
    queue.push(job);
  }
  updateBatch();
  updateCancelAll();
  // The button that was clicked is gone. Keep keyboard focus on the card itself - not on its Cancel
  // button, where a repeated Enter would stop the job it just started.
  if (focused && first) {
    first.el.tabIndex = -1;
    first.el.focus({ preventScroll: true });
  }
  void runQueue();
}

function removeJob(job: Job): void {
  ready.delete(job);
  job.password = null;
  // The focused Remove button goes with the card: move focus to a neighbouring card (not one of its
  // buttons, which a repeated Enter would press, nor "Convert all files", which shares the list), or
  // to the file picker.
  const hadFocus = job.el.contains(document.activeElement);
  const cards = [...jobsList.querySelectorAll<HTMLElement>(':scope > .job')];
  const at = cards.indexOf(job.el);
  const neighbour = cards[at + 1] ?? cards[at - 1] ?? null;
  // The card leaves whole: its preview closes in the same update, so it doesn't shrink first, and
  // "Convert all files" moves or goes in it too.
  moveCards(() => {
    if (previewing?.job === job) closePreview();
    job.el.remove();
    updateBatch();
    if (!hadFocus) return;
    if (neighbour) neighbour.tabIndex = -1;
    (neighbour ?? fileInput).focus();
  });
}

/**
 * What a card's own button does: take a ready file off the list, stop the running one, or drop a
 * queued one before it starts. (A running file's card turns "Cancelled" when its job has stopped.)
 */
function cancelJob(job: Job): void {
  if (ready.has(job) || job.unlock) {
    job.controller.abort(); // stops making its PDF, if its images are still being made into one
    return removeJob(job);
  }
  job.controller.abort();
  const queued = queue.indexOf(job);
  if (queued >= 0) {
    queue.splice(queued, 1);
    reshape(job, () => setState(job, 'cancelled', 'Cancelled'));
  }
  updateCancelAll();
}

/**
 * "Convert all files" appears while two or more files are waiting, just above the first of them: with
 * the files it converts, not above finished ones (ADR 41). Cards join the list in the order they are
 * added, as they join `ready`, so its first is the topmost waiting card.
 */
function updateBatch(): void {
  batchBar.hidden = ready.size < 2;
  convertAllButton.textContent = `Convert all ${ready.size} files`;
  const [first] = ready;
  if (batchBar.hidden || !first || batchBar.nextElementSibling === first.el) return;
  const hadFocus = batchBar.contains(document.activeElement);
  first.el.before(batchBar);
  if (hadFocus) convertAllButton.focus({ preventScroll: true }); // moving it in the page let go of focus
}
convertAllButton.addEventListener('click', () => convert([...ready]));

/** The files converting or waiting, the running one first (a cancelled running file no longer counts). */
function activeJobs(): Job[] {
  return [...(current && !current.controller.signal.aborted ? [current] : []), ...queue];
}

/**
 * "Cancel all" appears while two or more files are converting or waiting, in the same way as "Convert all
 * files" (ADR 41): an item of the list, just above the topmost of them. Ready files are not among them.
 */
function updateCancelAll(): void {
  const active = activeJobs();
  const hadFocus = cancelBar.contains(document.activeElement);
  cancelBar.hidden = active.length < 2;
  if (cancelBar.hidden) {
    // It went away under the keyboard (the run is down to one file): focus the card it sat above.
    const below = cancelBar.nextElementSibling;
    if (hadFocus && below instanceof HTMLElement) {
      below.tabIndex = -1;
      below.focus({ preventScroll: true });
    }
    return;
  }
  const top = topmost(active);
  if (!top || cancelBar.nextElementSibling === top.el) return;
  top.el.before(cancelBar);
  if (hadFocus) cancelAllButton.focus({ preventScroll: true }); // moving it in the page let go of focus
}

/** The card nearest the top of the list: cards sit in the order they were added, not converted. */
function topmost(jobs: readonly Job[]): Job | undefined {
  return jobs.reduce<Job | undefined>(
    (top, job) =>
      top && !(job.el.compareDocumentPosition(top.el) & Node.DOCUMENT_POSITION_FOLLOWING) ? top : job,
    undefined,
  );
}

/** Cancel the running file and every queued one, as each card's own Cancel does. */
function cancelAll(): void {
  const jobs = activeJobs();
  const hadFocus = cancelBar.contains(document.activeElement);
  const first = topmost(jobs);
  for (const job of jobs) cancelJob(job);
  updateCancelAll();
  // The button is gone. Keep keyboard focus on the first card it cancelled, as converting does.
  if (hadFocus && first) {
    first.el.tabIndex = -1;
    first.el.focus({ preventScroll: true });
  }
}
cancelAllButton.addEventListener('click', cancelAll);

const stem = (file: File) => stemOf(file.name);

/** Count a job that ended (ADR 13), unless it was the sample: the totals are of people's own files. */
const count = (job: Job, ...event: Parameters<typeof countJob>) => {
  if (!job.added.sample) countJob(...event);
};

/**
 * What the card says while pages are read: how to pick up where it stops, or, for a file with a
 * password, whose pages are never saved (ADR 53), to keep the tab open.
 */
const progressNote = (job: Job) =>
  job.added.sample
    ? 'Keep this tab visible: hidden tabs run much slower.'
    : job.password
      ? "Keep this tab open and visible: hidden tabs run much slower. Progress isn't saved for files with a password."
      : `Keep this tab visible: hidden tabs run much slower. Progress is saved: if this tab closes, ${addAgain(job)} to continue.`;

/** How to pick up saved progress: the same file again, or the same images together (ADR 50). */
const addAgain = ({ added }: Job) =>
  added.images > 1
    ? 'add the same images together again'
    : added.images
      ? 'add the same image again'
      : 'drop the same file again';

// --- Converting --------------------------------------------------------------------------------

async function runQueue(): Promise<void> {
  if (running) return;
  running = true;
  // A conversion is the heavy work: an open preview's copies of a file never sit beside it. (A
  // preview opened by hand during a conversion is the visitor's choice; samples then use one worker.)
  closePreview();
  hiddenWarning.hidden = true;
  await keepAwake(true);
  try {
    for (let job = queue.shift(); job; job = queue.shift()) {
      current = job;
      jobStarted();
      jobEnded(await runJob(job));
    }
  } finally {
    running = false;
    current = null;
    updateCancelAll();
    runEnded();
    await keepAwake(false);
  }
}

// --- Progress in the tab title -------------------------------------------------------------------
// Visitors are told to keep the tab visible, so they glance at the tab strip (text in tabtitle.ts).

/** The product's name (brand.json, filled in by vite.config.ts). */
declare const __BRAND_NAME__: string;
/**
 * What progress titles end with: the name alone, so "42% - ClearScan" stays readable in a narrow tab.
 * The page's own title is longer, for search (ADR 48), and comes back once the visitor has seen a result.
 */
const brand = __BRAND_NAME__;
const pageTitle = document.title;
/**
 * This run of the queue, until it empties: files started so far (a queued file cancelled before its
 * turn never starts, so it never moves the count), and how many ended done or failed, or found they
 * need a password (ADR 53).
 */
const run = { started: 0, finished: 0, failed: 0, locked: 0 };
/** Whether the title now reports a finished run ("Done - ...") that the visitor hasn't seen yet. */
let reportsResult = false;

/** Show how the running file is getting on, with its place among this run's files if there are several. */
function showWorkingTitle(stage: TitleStage): void {
  reportsResult = false;
  document.title = workingTitle(brand, stage, { at: run.started, of: run.started + queue.length });
}

/** The queue has emptied: report how the run went, or go back to the plain title if nothing was kept. */
function runEnded(): void {
  const title = finishedTitle(brand, run);
  run.started = run.finished = run.failed = run.locked = 0;
  reportsResult = title !== null;
  document.title = title ?? pageTitle;
}

/** The visitor is back (touched the page, or came to the tab): the result has been seen. Not mid-run. */
function acknowledgeResult(): void {
  if (!reportsResult || running) return;
  reportsResult = false;
  document.title = pageTitle;
}
for (const type of ['pointerdown', 'keydown'] as const) {
  addEventListener(type, acknowledgeResult, { capture: true, passive: true });
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') acknowledgeResult();
});

/** What happened to a file that was converting. */
/** locked: it needs a password, and waits for it in its card (ADR 53). */
type Outcome = 'done' | 'failed' | 'cancelled' | 'locked';

/** A file left the queue and starts converting. */
function jobStarted(): void {
  run.started++;
  showWorkingTitle({ kind: 'starting' });
  updateCancelAll();
  renderUnfinished(); // its saved pages, if any, are about to change: its row waits
}

/** A file stopped converting: done, failed, cancelled, or waiting for its password. */
function jobEnded(outcome: Outcome): void {
  if (outcome === 'done') run.finished++;
  else if (outcome === 'failed') run.failed++;
  else if (outcome === 'locked') run.locked++;
  current = null;
  updateCancelAll();
  void refreshUnfinished(); // pages saved by this run, or none left
}

/** A download shorter than this (ms) is shown as "Getting ready" rather than as a download. */
const DOWNLOAD_NOTICE_AFTER = 400;
/** While the PDF is built, its page count is written at most this often (ms): screen readers read it out. */
const BUILDING_TEXT_EVERY = 1000;

async function runJob(job: Job): Promise<Outcome> {
  const startedAt = performance.now();
  const languages = selectedLanguages();
  let firstPageAt = 0;
  let workStartedAt = 0; // after the engine download, for the time per page
  let pageCount = 0; // known once the PDF is open; reported (rounded) to the usage counter
  let pagesDone = 0; // pages read (and saved for resume), counting restored ones
  let buildingShownAt = -Infinity;
  // Pages still finishing when a job is cancelled or fails report progress late: they must not write
  // over the card's final state ("Cancelled", an error) or bring back the "Progress is saved" line.
  let ended = false;
  const stale = () => ended || job.controller.signal.aborted;
  // From the browser's caches (or a finished preload) the download step takes a moment; it is only
  // shown as a download once it has lasted DOWNLOAD_NOTICE_AFTER, so returning visitors never see it
  // flash by. A timer reveals it even if no bytes arrive in the meantime (a stalled connection).
  let download: { done: number; total: number } | null = null;
  let downloadShown = false;
  let downloadTimer: ReturnType<typeof setTimeout> | undefined;
  const showDownload = () => {
    if (!download?.total || stale()) return;
    downloadShown = true;
    const percent = Math.min(99, Math.floor((download.done / download.total) * 100));
    job.status.textContent = `Downloading OCR engine - ${percent}%`;
    showDetail(job, 'One-time download. Next time it starts right away.');
    setProgress(job, download.done / download.total);
  };
  const onProgress = (progress: OcrProgress) => {
    if (stale()) return;
    const { stage, done, total } = progress;
    showWorkingTitle(titleStage(progress));
    if (stage !== 'downloading') {
      clearTimeout(downloadTimer);
      workStartedAt ||= performance.now();
    }
    if (stage === 'starting-engine' || stage === 'recognizing') pageCount = total;
    if (stage === 'recognizing' || stage === 'assembling') pagesDone = Math.max(pagesDone, done);
    switch (stage) {
      case 'downloading':
        download = { done, total };
        if (downloadShown) showDownload();
        else downloadTimer ??= setTimeout(showDownload, DOWNLOAD_NOTICE_AFTER);
        return;
      case 'recognizing': {
        const restored = progress.restored ?? 0;
        const fresh = done - restored; // pages processed in this run (the ETA ignores restored ones)
        if (fresh === 1) firstPageAt = performance.now();
        let eta = '';
        if (fresh >= 3) {
          const perPage = (performance.now() - firstPageAt) / (fresh - 1);
          eta = ` - about ${formatDuration(perPage * (total - done))} left`;
        }
        job.status.textContent =
          fresh === 0 && restored
            ? `Resuming - ${plural(restored, 'page')} of ${total.toLocaleString()} already done`
            : `Page ${done.toLocaleString()} of ${total.toLocaleString()}${eta}`;
        showDetail(job, progressNote(job));
        setProgress(job, total ? done / total : null);
        return;
      }
      case 'assembling':
        if (performance.now() - buildingShownAt >= BUILDING_TEXT_EVERY) {
          buildingShownAt = performance.now();
          job.status.textContent = `Building searchable PDF - page ${done.toLocaleString()} of ${total.toLocaleString()}`;
        }
        setProgress(job, total ? done / total : null);
        return;
      case 'opening':
        job.status.textContent = 'Opening PDF';
        showDetail(job, '');
        break;
      case 'starting-engine':
        job.status.textContent = `Starting OCR engine - ${plural(total, 'page')}`;
        break;
      case 'saving':
        job.status.textContent = 'Saving PDF';
        break;
    }
    setProgress(job, null);
  };

  let failed = CONVERT_FAILED; // what a failure core didn't describe says
  try {
    job.status.textContent = 'Getting ready';
    setProgress(job, null);
    // The OCR pipeline (pdf.js, pdf-lib, Tesseract.js) is ~900 KB; loaded on first use or by preload().
    const { ocrPdf, forgetJob } = await import('@clearscan/core');
    // The summary is extra: if its code can't load (offline, a site update), the files still arrive.
    const views = import('./summary').catch(() => null);
    if (job.building) {
      showBuilding(job);
      failed = IMAGES_FAILED;
      await job.building;
      failed = CONVERT_FAILED;
    }
    const bytes = new Uint8Array(await job.file.arrayBuffer());
    await released; // a preview closed just now may still be letting go of its copies of a file
    const result = await ocrPdf(bytes, {
      assets,
      createCanvas,
      onProgress,
      signal: job.controller.signal,
      languages,
      forceOcr: forceOcr.checked,
      fileName: job.added.name, // kept with the saved pages, on this device only (ADR 47)
      password: job.password ?? undefined, // then nothing is saved (ADR 53)
      resume: !job.added.sample, // nor for the sample, which is a click away
    });
    const finishedAt = performance.now();
    const elapsedMs = finishedAt - startedAt;
    logPageFailures(result.failures);
    if (result.jobKey) finishedKeys.add(result.jobKey); // its saved pages wait for the download (see below)
    const summaryModule = await views;
    const summarise = (onInspect: InspectPage) => {
      if (!summaryModule) throw new Error('Summary unavailable');
      const { checkPlan, renderSummary, summarize } = summaryModule;
      const summary = summarize(result, {
        inputBytes: job.added.size, // what was added: for images, them, not the PDF made of them
        elapsedMs,
        workMs: finishedAt - (workStartedAt || startedAt),
        languages: languages.map(languageName),
      });
      return { summary, view: renderSummary(summary, job.added.name, onInspect), plan: checkPlan(summary) };
    };
    // Once the visitor has the file its saved pages go, and so does its row in the unfinished list.
    // Its key stays among `finishedKeys` until the pages are gone, so no read in between lists it.
    const forgetThenRefresh = (key: string) =>
      forgetJob(key).then(() => {
        finishedKeys.delete(key);
        return refreshUnfinished();
      });
    reshape(job, () => finish(job, result, elapsedMs, forgetThenRefresh, summarise));
    count(job, 'done', {
      fileBytes: job.file.size,
      pages: result.pages.length,
      languages: languages.length,
      again: job.again,
      tried: job.tried,
      result: result.pages,
    });
    return 'done';
  } catch (error) {
    ended = true;
    // Cancelled, even if opening the file failed first: pdf-lib's parse can't be interrupted, so a
    // file found to need a password can report that after Cancel.
    const cancelled =
      job.controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError');
    if (!cancelled && needsPassword(error)) {
      // Nothing was read: it waits for its password, as when its pages are opened (ADR 53).
      askForPassword(job, error.code === 'wrong-password');
      return 'locked';
    }
    count(job, cancelled ? 'cancelled' : 'failed', {
      fileBytes: job.file.size,
      pages: pageCount,
      languages: languages.length,
      again: job.again,
      tried: job.tried,
    });
    if (cancelled) {
      reshape(job, () => {
        setState(job, 'cancelled', 'Cancelled');
        // Pages read so far stay saved, so the same file picks up where it stopped. (After a failure
        // there is no such hint: the same file fails the same way.)
        if (pagesDone && !job.password && !job.added.sample)
          showDetail(job, `Progress is saved: ${addAgain(job)} to continue.`);
      });
    } else {
      logError(error);
      reshape(job, () => setState(job, 'error', userMessage(error, failed)));
    }
    return cancelled ? 'cancelled' : 'failed';
  }
}

function finish(
  job: Job,
  result: OcrResult,
  elapsedMs: number,
  forgetJob: (key: string) => Promise<void>,
  summarise: (onInspect: InspectPage) => {
    summary: Summary;
    view: HTMLElement;
    plan: CheckPlan | null;
  },
): void {
  const name = stem(job.file);
  const pages = result.pages.length;
  const failed = result.failures.map(({ index }) => index + 1);
  const ocrPages = pages - result.keptPages - failed.length;
  // Pages nothing was found on though they aren't blank are named in the line below, as worth checking
  // (ADR 57): they are not counted as blank here.
  const blank = result.emptyPages - result.pages.filter((p) => p.unreadInk).length;
  let note = `Done - ${plural(pages, 'page')} in ${formatDuration(elapsedMs)}`;
  if (ocrPages && result.emptyPages === ocrPages)
    note += '. No text was found on any page - check the PDF is a scan of text.';
  else if (blank) note += ` (${plural(blank, 'blank page')})`;
  // Said on the card itself, not only in the summary: those pages have no new text (ADR 28).
  if (failed.length === 1) note += `. Couldn't read page ${failed[0]}, so it's kept as it was`;
  else if (failed.length) note += `. Couldn't read pages ${pageList(failed)}, so they're kept as they were`;
  setState(job, 'done', note);

  // The two files, kept on the job: the links, the ZIP, the folder save and the comparison all use these
  // same Blobs (ADR 45), so the PDF's bytes exist once.
  const outputs: Outputs = {
    stem: name,
    pdf: new Blob([result.pdf as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }),
    pdfName: outputName(name, 'pdf'),
    text: new Blob([result.text], { type: 'text/plain;charset=utf-8' }),
    textName: outputName(name, 'txt'),
    jobKey: result.jobKey,
  };
  job.outputs = outputs;
  const pdfLink = downloadLink(outputs.pdf, outputs.pdfName, 'Searchable PDF');
  pdfLink.classList.add('primary');
  // Once the user has the file, the saved per-page results are no longer needed.
  const { jobKey } = outputs;
  if (jobKey) pdfLink.addEventListener('click', () => void forgetJob(jobKey), { once: true });
  const textLink = downloadLink(outputs.text, outputs.textName, 'Text file');
  for (const link of [pdfLink, textLink]) link.addEventListener('click', () => taken([job]), { once: true });
  job.actions.append(pdfLink, textLink);
  finished.add(job);
  if (!job.added.sample) {
    untaken.add(job);
    if (!job.again) countUsed(); // the same file converted again is still one
  }
  updateResults();

  // The summary comes last: if drawing it fails, the files are still there to download.
  try {
    let check: CheckView | null = null;
    const { summary, view, plan } = summarise(async (page, note) => {
      if (check) await checkPages(check, page, note);
    });
    check = plan && addCheck(job, summary, plan);
    job.readWell = readWell(summary);
    showQuality(job, summary, check);
    showLanguageHint(job, summary);
    job.actions.after(view); // below the downloads, which come first (ADR 59)
  } catch (error) {
    console.error(error);
  }
  if (job.added.sample) job.actions.parentElement?.append(sampleNote()); // last, under Details (ADR 63)
  // Just above the downloads, which it is about (ADR 53).
  if (job.password) {
    const note = document.createElement('p');
    note.className = 'job-note';
    note.textContent = 'The searchable PDF opens with the same password. The text file has none.';
    job.actions.before(note);
    offerRemoval(job, outputs, pdfLink, note);
  }
}

/** What the comparison of a converted file ends in: its PDF, as on its card (ADR 72). */
function exportButton(job: Job, outputs: Outputs): HTMLButtonElement {
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'btn primary compare-export';
  const what = document.createElement('span');
  what.textContent = ' searchable PDF'; // a phone shows only "Export"
  save.append('Export', what);
  save.addEventListener('click', () => {
    saveBlob(outputs.pdf, outputs.pdfName);
    taken([job]);
    const { jobKey } = outputs;
    if (jobKey)
      void import('@clearscan/core/resume').then(({ forgetJob }) => forgetJob(jobKey)).catch(() => {});
  });
  return save;
}

function showQuality(job: Job, summary: Summary, check: CheckView | null): void {
  const parts: string[] = [];
  if (summary.restored) parts.push(`${plural(summary.restored, 'page')} restored from an earlier run`);
  if (summary.kept) parts.push(`${plural(summary.kept, 'page')} already had real text, kept as is`);
  if (summary.averageConfidence !== null)
    parts.push(`average confidence ${Math.round(summary.averageConfidence)}%`);
  const text = parts.join(' - ');
  const detail: (string | Node)[] = [text && text.charAt(0).toUpperCase() + text.slice(1)];
  // Pages worth checking, by why: low on confidence, or nothing found on a page that isn't blank (ADR
  // 57). Each page number shown opens that page (ADR 44); the "and 4 more" of a long list is just text.
  // Pages low on confidence only exist beside an average; the others can stand alone, when no page read.
  const worth: [pages: number[], why: string][] = [
    [summary.lowPages, 'low confidence'],
    [summary.unreadPages, 'no text found, but not blank'],
  ];
  let said = false;
  for (const [pages, why] of worth) {
    if (!pages.length) continue;
    detail.push(said ? '; ' : text ? ' - worth checking: ' : 'Worth checking: ');
    detail.push(`page${pages.length === 1 ? '' : 's'} `);
    for (const part of pageListParts(pages)) {
      if (typeof part === 'string') detail.push(part);
      else detail.push(check ? pageButton(check, part) : part.toLocaleString());
    }
    detail.push(` (${why})`);
    said = true;
  }
  showDetailParts(job, detail);
}

/** A page number in the detail line, as a button that opens the comparison at that page. */
function pageButton(check: CheckView, page: number): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'link page';
  button.textContent = page.toLocaleString();
  button.setAttribute('aria-label', `Check page ${page.toLocaleString()}`);
  button.addEventListener('click', () => void checkPages(check, page));
  return button;
}

function showDetail(job: Job, text: string): void {
  job.detail.textContent = text;
  job.detail.hidden = !text;
}

/** The detail line made of text and buttons (see showQuality). */
function showDetailParts(job: Job, parts: readonly (string | Node)[]): void {
  job.detail.replaceChildren(...parts);
  job.detail.hidden = !job.detail.textContent;
}

// --- After converting: compare the pages (ADR 44) ----------------------------------------------

/** The controls that open a finished card's pages: its button, the line for what goes wrong, its plan. */
interface CheckView {
  job: Job;
  summary: Summary;
  plan: CheckPlan;
  button: HTMLButtonElement;
  note: HTMLElement;
}

interface Checking {
  view: CheckView;
  /** Set while the file is being opened; `preview` once it is. */
  opening: Promise<PdfPreview> | null;
  preview: PdfPreview | null;
  compare: Compare | null;
  abort: AbortController;
}
/**
 * The one finished card whose pages are open: the file and its result, as a try's are (ADR 14). Opened
 * when the visitor asks, released when the comparison closes. Never beside a review's preview.
 */
let checking: Checking | null = null;

/** Add the button that opens a finished card's pages, beside its downloads. */
function addCheck(job: Job, summary: Summary, plan: CheckPlan): CheckView {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn check-pages';
  button.textContent = plan.label;
  // For screen readers and sighted users alike: what went wrong, on the card, never in the downloads' way.
  const note = document.createElement('span');
  note.className = 'action-note';
  note.setAttribute('role', 'status');
  const view: CheckView = { job, summary, plan, button, note };
  button.addEventListener('click', () => void checkPages(view, plan.pages[0] ?? 1));
  job.actions.append(button, note);
  return view;
}

/**
 * Open the comparison of a finished file at a page (1-based). It steps through the plan's pages, or
 * through the whole file when the page isn't one of them (chosen in the chart, ADR 59). Reads the file
 * and the result's Blob only now and lets both go when the dialog closes. While opening, the button says
 * so and keeps focus. What goes wrong is said in `note`, beside whatever was pressed.
 */
async function checkPages(view: CheckView, page: number, note = view.note): Promise<void> {
  const { job, summary, plan, button } = view;
  const { outputs } = job;
  if (!outputs || checking?.view.job === job) return; // opening or open already
  closeCheck(); // another card's, still opening
  closePreview(); // one file's pages at a time
  const current: Checking = {
    view,
    opening: null,
    preview: null,
    compare: null,
    abort: new AbortController(),
  };
  checking = current;
  view.note.textContent = '';
  note.textContent = '';
  button.textContent = 'Opening pages';
  button.setAttribute('aria-busy', 'true');
  try {
    const [core, views, { pagesFrom }] = await Promise.all([
      import('@clearscan/core'),
      import('./compare'),
      import('./summary'),
    ]);
    await released; // a preview closed just now may still be letting go of its copies of a file
    if (checking !== current) return;
    // The same way a try opens them, so the pages are drawn the same way.
    const bytes = new Uint8Array(await job.file.arrayBuffer());
    if (checking !== current) return;
    current.opening = core.openPreview(bytes, {
      assets,
      createCanvas,
      signal: current.abort.signal,
      password: job.password ?? undefined,
    });
    const preview = await current.opening;
    if (checking !== current) return; // closed while opening; closeCheck closes it
    current.preview = preview;
    const result = await preview.openResult(new Uint8Array(await outputs.pdf.arrayBuffer()));
    if (checking !== current) return;
    if (result.pageCount !== preview.pageCount) throw new Error('The result has a different number of pages');
    // A converted file keeps its pages in place, so page n of the file is page n of the result.
    const pages = pagesFrom(plan, page, summary.pages);
    const steps = pages.map((n) => ({
      original: n - 1,
      result: n - 1,
      point: summary.series[n - 1],
    }));
    const start = pages.indexOf(page);
    const compare = views.createCompare({
      original: preview,
      result,
      steps,
      start,
      name: job.file.name,
      actions: [exportButton(job, outputs)],
      onClose: closeCheck,
    });
    current.compare = compare;
    job.el.append(compare.element);
    compare.open();
    // The dialog now covers the card; its button is as it was before, for when the dialog closes.
    button.textContent = plan.label;
    button.removeAttribute('aria-busy');
  } catch (error) {
    if (checking !== current) return; // closed meanwhile: nobody is waiting for this
    logError(error);
    closeCheck();
    // The files are not affected: only looking at them is.
    note.textContent = "Couldn't open the pages to compare. The files are still ready to download.";
  }
}

/**
 * Close the open comparison, if any, and let go of the file and its result. The release joins
 * `released`, so a conversion starting meanwhile waits for it, as it does for a preview (closePreview).
 */
function closeCheck(): void {
  if (!checking) return;
  const { view, opening, preview, compare, abort } = checking;
  checking = null;
  abort.abort();
  compare?.dispose(); // closes the dialog and revokes its page images
  // Still opening: let go of it once it is open (an aborted open keeps nothing). Closing a preview
  // closes its result too.
  const release = preview ? preview.close() : (opening?.then((p) => p.close()) ?? Promise.resolve());
  released = Promise.all([released, release.catch(() => {})]);
  view.button.textContent = view.plan.label;
  view.button.removeAttribute('aria-busy');
  // Safari doesn't focus a button a mouse clicks, so closing the dialog left focus on nothing.
  if (document.activeElement === document.body) view.button.focus({ preventScroll: true });
}

// --- After converting: all the files at once (ADR 45) -------------------------------------------

/** Cards of files that are ready to download. A card never leaves once it is finished. */
const finished = new Set<Job>();
/** Finished cards with nothing taken yet (a download, the ZIP or a folder save): leaving asks first. */
const untaken = new Set<Job>();
/** Cards that had the question about the app. */
const askedOn = new WeakSet<Job>();
const starTemplate = byId<HTMLTemplateElement>('star-tpl');
const taken = (jobs: readonly Job[]) => {
  for (const job of jobs) untaken.delete(job);
  // Then one card may offer the app (ADR 75), never the sample's. Not after a ZIP or folder
  // save that took a while: the card's parts below would move just as a thumb reaches for them.
  const own = jobs.filter(({ added }) => !added.sample);
  const [job] = own;
  if (
    !job ||
    !own.every(({ readWell }) => readWell) ||
    (saving && performance.now() - savingSince > TAP_LASTS)
  )
    return;
  const change = (update: () => void): void => {
    // The comparison is part of the card: with it open there is nothing to see glide.
    if (job.el.querySelector('dialog[open]')) update();
    else void reshape(job, update);
  };
  // One question to a card: after the app's, the star waits for another file (ADR 78).
  if (offerInstall(job.actions, change)) askedOn.add(job);
  else if (!askedOn.has(job)) offerStar(starTemplate, job.actions, change);
};
/** A ZIP or a folder save is under way: further clicks are ignored (focus stays where it is). */
let saving = false;
let savingSince = 0;
/** Up to this long after a tap, what moves is still its answer (as browsers count layout shifts). */
const TAP_LASTS = 500;
const ZIP_NAME = 'searchable-pdfs.zip';
const canPickFolder = 'showDirectoryPicker' in window;

/**
 * Ask the visitor for a folder to save into (File System Access API, not in TypeScript's DOM types).
 * Asked straight from the click, before save.ts loads: the picker needs the click's user activation,
 * which loading a module could outlast. The same folder is offered next time, where the browser allows.
 */
const pickFolder = (): Promise<unknown> =>
  (
    window as unknown as { showDirectoryPicker(options: { id: string; mode: 'readwrite' }): Promise<unknown> }
  ).showDirectoryPicker({ id: 'ocr-output', mode: 'readwrite' });

/** The finished files in the order of their cards on the page: the order they go into a ZIP. */
function finishedInOrder(): Job[] {
  const byCard = new Map([...finished].map((job) => [job.el, job]));
  return [...jobsList.querySelectorAll<HTMLElement>(':scope > .job')].flatMap((el) => byCard.get(el) ?? []);
}

/**
 * "Download all" appears while two or more files are finished, just above the first of them, as
 * "Convert all files" does above the waiting ones (updateBatch). It moves if a card above that one
 * finishes later, and keeps keyboard focus when it does.
 */
function updateResults(): void {
  const done = finishedInOrder();
  resultsBar.hidden = done.length < 2;
  saveButton.hidden = !canPickFolder;
  if (!saving) {
    zipButton.textContent = `Download all ${done.length.toLocaleString()} files (ZIP)`;
    saveButton.textContent = 'Save all to a folder';
  }
  const [first] = done;
  if (resultsBar.hidden || !first || resultsBar.nextElementSibling === first.el) return;
  const focused = resultsBar.contains(document.activeElement) ? document.activeElement : null;
  first.el.before(resultsBar);
  if (focused instanceof HTMLElement) focused.focus({ preventScroll: true }); // moving it let go of focus
}

/** Say how a download or save went, for everyone: a status line in the bar. */
function sayResult(text: string, error = false): void {
  resultsNote.classList.toggle('error', error);
  resultsNote.textContent = text;
}

/**
 * The saved page results of these files are no longer needed: the visitor has the files (best effort).
 * The list of unfinished work is read again afterwards, as after a single PDF link (ADR 47).
 */
function forgetSaved(jobs: readonly Job[]): void {
  const keys = jobs.flatMap(({ outputs }) => (outputs?.jobKey ? [outputs.jobKey] : []));
  // Each key stays among `finishedKeys` until its pages are gone, so no read in between lists it.
  void import('@clearscan/core/resume')
    .then(async ({ forgetJob }) => {
      for (const key of keys) {
        await forgetJob(key);
        finishedKeys.delete(key);
      }
    })
    .then(refreshUnfinished)
    .catch(() => {});
}

/** Run a ZIP or folder save once at a time; whichever button was clicked keeps focus and shows the progress. */
async function saveAll(
  run: (jobs: Job[], progress: (text: string) => void) => Promise<void>,
  button: HTMLButtonElement,
): Promise<void> {
  if (saving) return;
  saving = true;
  savingSince = performance.now();
  for (const each of [zipButton, saveButton]) each.setAttribute('aria-disabled', 'true');
  sayResult('');
  try {
    await run(finishedInOrder(), (text) => (button.textContent = text));
  } finally {
    saving = false;
    for (const each of [zipButton, saveButton]) each.removeAttribute('aria-disabled');
    updateResults(); // the counts, and the labels progress replaced
  }
}

zipButton.addEventListener('click', () => {
  void saveAll(async (jobs, progress) => {
    try {
      const save = await import('./save');
      const entries = save.zipEntries(jobs.flatMap(({ outputs }) => (outputs ? [outputs] : [])));
      const limit = save.zipLimit(entries);
      if (limit) {
        // fflate writes no ZIP64, so a ZIP can't pass these (ADR 45).
        const problem =
          limit === 'size' ? 'Too big for one ZIP (4 GB at most).' : 'Too many files for one ZIP.';
        const way = canPickFolder
          ? 'Save all to a folder, or download the files one by one.'
          : 'Download the files one by one.';
        sayResult(`${problem} ${way}`, true);
        return;
      }
      progress('Making ZIP - 0%');
      sayResult('Making ZIP');
      const zip = await save.makeZip(entries, (fraction) =>
        progress(`Making ZIP - ${Math.min(99, Math.floor(fraction * 100))}%`),
      );
      saveBlob(zip, ZIP_NAME);
      taken(jobs);
      forgetSaved(jobs);
      sayResult(`Downloaded ${ZIP_NAME} - ${plural(entries.length, 'file')}.`);
    } catch (error) {
      logError(error);
      sayResult("Couldn't make the ZIP. The files can still be downloaded one by one.", true);
    }
  }, zipButton);
});

saveButton.addEventListener('click', () => {
  void saveAll(async (jobs, progress) => {
    try {
      const picking = pickFolder(); // first, while the click still counts as the visitor's
      picking.catch(() => {}); // saveToFolder handles a closed picker; this covers save.ts failing to load
      const save = await import('./save');
      // A finished card always has its outputs, so `outcome.saved` indexes `jobs` as well as the files.
      const outcome = await save.saveToFolder(
        picking,
        jobs.flatMap(({ outputs }) => (outputs ? [outputs] : [])),
        (done, total) => progress(`Saving - ${done.toLocaleString()} of ${total.toLocaleString()}`),
      );
      if (!outcome) return; // the picker was closed: nothing to say
      const saved = outcome.saved.flatMap((i) => jobs[i] ?? []);
      taken(saved);
      forgetSaved(saved);
      const { failed, written } = outcome;
      sayResult(
        failed
          ? `Couldn't save ${failed}.${written ? ` ${plural(written, 'file')} saved before it.` : ''}`
          : `Saved ${plural(written, 'file')} to the folder.`,
        Boolean(failed),
      );
    } catch (error) {
      logError(error);
      sayResult("Couldn't save to that folder. Try another one.", true);
    }
  }, saveButton);
});

// --- A likely wrong language ---------------------------------------------------------------------
// OCR in the wrong language gives poor text with no warning but a low confidence. After a try the
// same hint is part of its status line (review.ts).

const hintTemplate = byId<HTMLTemplateElement>('hint-tpl');

interface LanguageHint {
  el: HTMLElement;
  /** Offered once the languages chosen are not the ones the file was read with. */
  again: HTMLButtonElement;
  /** Names of the languages the file was read with. */
  languages: readonly string[];
}
const languageHints = new Set<LanguageHint>();

/**
 * When half or more of a finished file's pages read with low confidence, say so under its quality line,
 * with the way to change the language (and, once it has changed, to convert the file again with it). A
 * line of its own, not part of `job.detail`, which the next state of the card replaces.
 */
function showLanguageHint(job: Job, summary: Summary): void {
  // The summary's code is loaded (it made this summary); main.ts may only import its types.
  import('./summary')
    .then(({ languageMayBeWrong }) => {
      if (!languageMayBeWrong(summary)) return;
      const el = hintTemplate.content.firstElementChild?.cloneNode(true) as HTMLElement;
      const q = <T extends Element>(selector: string) => el.querySelector(selector) as T;
      const hint: LanguageHint = { el, again: q('.hint-again'), languages: summary.languages };
      q<HTMLButtonElement>('.hint-change').addEventListener('click', openLanguagePicker);
      // A new card for the same file, which the page scrolls to and opens (ADR 41); this one stays.
      hint.again.addEventListener('click', () => addFiles([job.file], job.added)); // still what it was added as
      job.detail.after(el);
      // Its text is a live region filled once it is in the page, so screen readers say it as well.
      setTimeout(() => (q<HTMLElement>('.hint-text').textContent = languageHintText(summary.languages)), 100);
      languageHints.add(hint);
      syncLanguageHints();
    })
    .catch(console.error); // an extra: the finished file is there either way
}

/** "Convert again in French" on each hint whose file was read with other languages than the ones chosen now. */
function syncLanguageHints(): void {
  const chosen = selectedLanguages().map(languageName);
  for (const hint of languageHints) {
    if (!hint.el.isConnected) {
      languageHints.delete(hint);
      continue;
    }
    const changed = chosen.join() !== hint.languages.join();
    hint.again.hidden = !changed;
    if (changed) hint.again.textContent = `Convert again in ${nameList(chosen)}`;
  }
}

// --- Unfinished work from earlier visits (ADR 47) -------------------------------------------------
// Pages already read are saved on this device (core's store). Nobody was told until they happened to
// drop the same file again, so they are listed, with a way to forget each.

const unfinishedSection = byId('unfinished');
const unfinishedList = byId<HTMLUListElement>('unfinished-list');
const unfinishedRowTemplate = byId<HTMLTemplateElement>('unfinished-row-tpl');
let unfinished: UnfinishedJob[] = [];
/** Counts reads and forgets: a read that started before the latest one must not bring a row back. */
let unfinishedVersion = 0;
/**
 * Jobs finished on this page whose file hasn't been downloaded: their saved pages stay until it is. They
 * are not "unfinished" while the finished card is right here, so their rows wait for the next visit.
 */
const finishedKeys = new Set<string>();

/** Read the saved jobs and show them. Best effort: where IndexedDB or the code isn't there, no section. */
async function refreshUnfinished(): Promise<void> {
  const version = ++unfinishedVersion;
  try {
    // Light, apart from the pipeline: nothing here pulls in pdf.js or Tesseract.js.
    const { unfinishedJobs } = await import('@clearscan/core/resume');
    const jobs = await unfinishedJobs();
    if (version !== unfinishedVersion) return;
    unfinished = jobs;
  } catch {
    return;
  }
  renderUnfinished();
}

/**
 * Bring the section up to date with what was read. Rows already there stay (the visitor may be on one's
 * button); a file that is converting now waits, as its saved pages are about to change.
 */
function renderUnfinished(): void {
  const converting = current?.added.name; // the name its pages are saved with (runJob's fileName)
  const shown = unfinished.filter(
    ({ key, name }) => !finishedKeys.has(key) && !(name && name === converting),
  );
  const rows = new Map(
    [...unfinishedList.children].map((row) => [(row as HTMLElement).dataset.key, row as HTMLElement]),
  );
  const keys = new Set(shown.map(({ key }) => key));
  for (const [key, row] of rows) if (!keys.has(key ?? '')) row.remove();
  for (const [at, job] of shown.entries()) {
    let row = rows.get(job.key);
    if (!row) {
      row = unfinishedRowTemplate.content.firstElementChild?.cloneNode(true) as HTMLElement;
      row.dataset.key = job.key;
      const forget = row.querySelector('button') as HTMLButtonElement;
      forget.setAttribute('aria-label', `Forget ${job.name || 'this file'}`);
      forget.addEventListener('click', () => forgetUnfinished(job.key));
    }
    const text = row.querySelector('.unfinished-text') as HTMLElement;
    const words = unfinishedText(job, selectedLanguages(), languageName, forceOcr.checked);
    if (text.textContent !== words) text.textContent = words;
    if (unfinishedList.children[at] !== row)
      unfinishedList.insertBefore(row, unfinishedList.children[at] ?? null);
  }
  unfinishedSection.hidden = shown.length === 0;
}

/** Delete a job's saved pages and its row. Focus goes to the next row's button, the previous one's, or the file picker. */
function forgetUnfinished(key: string): void {
  const rows = [...unfinishedList.children] as HTMLElement[];
  const at = rows.findIndex((row) => row.dataset.key === key);
  const hadFocus = rows[at]?.contains(document.activeElement) ?? false;
  const neighbour = rows[at + 1] ?? rows[at - 1];
  unfinished = unfinished.filter((job) => job.key !== key);
  unfinishedVersion++;
  renderUnfinished();
  if (hadFocus) (neighbour?.querySelector('button') ?? fileInput).focus();
  import('@clearscan/core/resume').then(({ forgetJob }) => forgetJob(key)).catch(() => {}); // best effort, like all of resume
}

// --- Keep the machine awake and the tab open while working -------------------

async function keepAwake(on: boolean): Promise<void> {
  try {
    if (on && !wakeLock && 'wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
    if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    // Not supported or denied: processing still works.
  }
}

document.addEventListener('visibilitychange', () => {
  if (!running) return;
  if (document.visibilityState === 'hidden') {
    // Hidden tabs are throttled hard; say so when the user comes back.
    hiddenWarning.hidden = false;
  } else {
    // The browser drops the lock when the tab is hidden; take it back.
    wakeLock = null;
    void keepAwake(true);
  }
});

window.addEventListener('beforeunload', (event) => {
  // Also while a ZIP is made or a folder save writes: leaving would lose the ZIP or cut a file short. And
  // while a converted file hasn't been taken: its pages stay saved, but the file would have to be added
  // again (a guide link in the footer is a click away), and one with a password isn't saved at all.
  if (running || saving || untaken.size) event.preventDefault();
});

initLanguagePicker(() => {
  previewing?.review?.invalidate(); // a try with the old languages no longer says how it would go
  syncLanguageHints();
  renderUnfinished(); // "switch to French to continue" depends on the languages chosen
  preload();
});

// --- Preload the engine while the visitor reads the page --------------------------------------
// About 4 MB the first time (engine + default language), then cached. Loading it while idle means
// the first PDF usually starts at once; a job that starts mid-preload joins the same downloads.
// Skipped when the visitor asked to save data or is on a very slow connection: the job still
// downloads everything it needs, with progress on its card.

interface NetworkInformation {
  saveData?: boolean;
  effectiveType?: string;
}

/** Whether the visitor asked to save data or is on a very slow connection. */
function savingData(): boolean {
  const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection;
  return Boolean(connection?.saveData) || /(^|-)2g$/.test(connection?.effectiveType ?? '');
}

/** The latest preload, so a second one can wait for it (see registerWorker). */
let preloading: Promise<unknown> = Promise.resolve();

function preload(): void {
  if (savingData()) return;
  // The review, summary, comparison and saving code too, so a file dropped later works even if the
  // network has gone. (The ZIP library is not: it is fetched when a ZIP is made.)
  void Promise.all([import('./review'), import('./summary'), import('./compare'), import('./save')]).catch(
    () => {},
  );
  preloading = import('@clearscan/core')
    .then(({ prepareEngine }) => prepareEngine(assets, selectedLanguages()))
    .catch(() => {
      // Offline or a network hiccup: the job will try again and report a real failure.
    });
}

function whenIdle(run: () => void): void {
  if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 4000 });
  else setTimeout(run, 1500);
}
/**
 * The headline's story (ADR 77): twice, or once for people who have used the site. Without it the headline stands as it
 * is written, so a failure is no loss.
 */
function playHeadline(): void {
  const h1 = document.querySelector<HTMLElement>('h1');
  const mark = h1?.querySelector<HTMLElement>('mark');
  if (!h1 || !mark || matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)').matches) return;
  import('./headline')
    .then(({ playHeadline }) => playHeadline(h1, mark, byId('jobs'), filesUsed() ? 1 : 2))
    .catch(() => {});
}
/**
 * What waits for the page to be idle after load: the preload, and the list of unfinished work. The list
 * is local and tiny, so it is read even where the preload is skipped to save data.
 */
function atIdle(): void {
  preload();
  playHeadline();
  void refreshUnfinished();
}
if (document.readyState === 'complete') whenIdle(atIdle);
else window.addEventListener('load', () => whenIdle(atIdle), { once: true });

// --- Work offline (ADR 46) ----------------------------------------------------------------------
// The service worker stores the page, its code and pdf.js's data (about 4 MB) and, as the app fetches
// them, the engine scripts. Best effort, like preload(): without it the site works as it always did.
// Not in `pnpm dev` (nothing is built there to store), and not for a visitor saving data, who asked
// for the opposite of a few more MB downloaded in the background.

function registerWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator) || savingData()) return;
  const { serviceWorker } = navigator;
  // On the first visit the worker takes the page over once it is installed, usually while the engine
  // is still downloading without it. Once that is done, fetch it again, this time through the worker,
  // so it keeps the engine too (from the browser's cache, not the network). A download in progress
  // can't be joined: concurrent fetches of one file share a single transfer (core's download.ts).
  if (!serviceWorker.controller)
    serviceWorker.addEventListener('controllerchange', () => void preloading.then(preload), { once: true });
  serviceWorker.register('/sw.js').catch(() => {});
}
if (document.readyState === 'complete') whenIdle(registerWorker);
else window.addEventListener('load', () => whenIdle(registerWorker), { once: true });

// Before M3, Tesseract.js cached language models in its own IndexedDB database ("keyval-store",
// from idb-keyval). Models now live in the Cache API, checked against known hashes, so that copy
// (tens of MB per language) is dead weight on returning visitors' disks. Delete it if present.
async function dropLegacyModelCache(): Promise<void> {
  try {
    const databases = await indexedDB.databases();
    if (databases.some((db) => db.name === 'keyval-store')) indexedDB.deleteDatabase('keyval-store');
  } catch {
    // IndexedDB unavailable (e.g. some private modes): nothing was cached there either.
  }
}
void dropLegacyModelCache();
