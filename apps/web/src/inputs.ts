// What a drop or a pick is made into (ADR 50): each PDF is a file of its own, and the images that
// arrive together become one PDF, a page each in the order of their names. Pure, so it is tested
// apart from the page.

/** What the app reads. Image kinds are the ones every supported browser decodes. */
export type InputKind = 'pdf' | 'image';

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const IMAGE_EXTENSION = /\.(jpe?g|jfif|png|webp)$/i; // .jfif: JPEGs as Windows saves some

/**
 * A PDF, an image, or neither (null), by the type the browser reports or else the name. The type comes
 * first: a PDF made from images keeps the first image's name (main.ts, `buildFromImages`).
 */
export function inputKind(file: { name: string; type: string }): InputKind | null {
  if (file.type === 'application/pdf') return 'pdf';
  if (IMAGE_TYPES.has(file.type)) return 'image';
  if (/\.pdf$/i.test(file.name)) return 'pdf';
  if (IMAGE_EXTENSION.test(file.name)) return 'image';
  return null;
}

/** Images of kinds that aren't read (ADR 50), such as iPhone photos (HEIC) and scanners' TIFFs. */
const OTHER_IMAGE = /\.(heic|heif|tiff?|avif|gif|bmp)$/i;

/** What the card of a file that is neither a PDF nor a readable image says, with what to do instead. */
export function rejectionText(file: { name: string; type: string }): string {
  return file.type.startsWith('image/') || OTHER_IMAGE.test(file.name)
    ? 'Only JPG, PNG and WebP images can be read. Save this one as JPG or PNG and add that.'
    : 'Not a PDF or an image (JPG, PNG or WebP).';
}

/** What one card is made of: a PDF, images that become one PDF, or a file neither can be. */
export type Input<F> = { kind: 'pdf'; file: F } | { kind: 'images'; files: F[] } | { kind: 'other'; file: F };

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * The cards a drop makes, in the order its files came. Its images make one card, where the first of
 * them came, sorted by name as a file manager sorts them ("IMG_2" before "IMG_10"); files with the
 * same name keep the order they came in. Drop order alone can't be relied on: browsers hand a drop's
 * files over in whatever order the system lists them.
 */
export function groupInputs<F extends { name: string; type: string }>(files: readonly F[]): Input<F>[] {
  const inputs: Input<F>[] = [];
  let images: F[] | null = null;
  for (const file of files) {
    const kind = inputKind(file);
    if (kind === 'pdf') inputs.push({ kind, file });
    else if (kind === null) inputs.push({ kind: 'other', file });
    else if (images) images.push(file);
    else {
      images = [file];
      inputs.push({ kind: 'images', files: images });
    }
  }
  images?.sort((a, b) => byName.compare(a.name, b.name)); // stable: same names keep their order
  return inputs;
}

/** A card's name for images made into one PDF: the first image's name, and how many more there are. */
export function imagesLabel(images: readonly { name: string }[]): string {
  const [first] = images;
  const more = images.length - 1;
  if (!first) return '';
  return more ? `${first.name} and ${more.toLocaleString()} more image${more === 1 ? '' : 's'}` : first.name;
}

/** What a card stands for: a PDF as added, or images made into one PDF (ADR 50). */
export interface Added {
  /** "scan.pdf", or "IMG_1.jpg and 2 more images". */
  name: string;
  /** Its tooltip: the name, or each image's on a line of its own. */
  title: string;
  /** In bytes: the PDF, or its images together. */
  size: number;
  /** How many images make its PDF; 0 for a PDF added as one. */
  images: number;
  /** The site's own sample (ADR 63), not a visitor's file: never counted, saved or asked about. */
  sample?: true;
}

/** What the card made of `input` stands for. */
export function addedOf<F extends { name: string; size: number }>(input: Input<F>): Added {
  if (input.kind !== 'images') {
    const { name, size } = input.file;
    return { name, title: name, size, images: 0 };
  }
  const { files } = input;
  const name = imagesLabel(files);
  return {
    name,
    title: files.length > 1 ? files.map((file) => file.name).join('\n') : name,
    size: files.reduce((sum, file) => sum + file.size, 0),
    images: files.length,
  };
}

/** A file's name without its extension, for what is made from it ("scan.pdf", "IMG_1.jpg" -> "scan", "IMG_1"). */
export const stemOf = (name: string): string => name.replace(/\.(pdf|jpe?g|jfif|png|webp)$/i, '');
