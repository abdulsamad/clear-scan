# 50. Images in: one PDF of their own pixels, upright

Date: 2026-12-07 - Status: accepted

## Context

ClearScan read only PDFs. Many documents never become one: a phone photo of a receipt or a contract,
a page saved by a scanner app as JPEG, a screenshot. People had to make a PDF elsewhere first, often
with a tool that uploads it, which is the thing ClearScan exists to avoid. Several photos of one
document should come out as one searchable file, not one PDF per photo.

## Decision

- **JPEG, PNG and WebP are read** (`.jfif` too, a JPEG as Windows saves some), chosen with the picker, dropped, or opened with the installed app
  (the manifest's `file_handlers`, ADR 46). These are the formats every supported browser decodes.
  A file is told apart by its type, else its extension (`apps/web/src/inputs.ts`), and core checks
  the bytes' signature. HEIC and TIFF are not read: most browsers can't decode them, and a decoder
  would be a new dependency of several hundred KB. Their card says which images are read and to save
  them as JPG or PNG; a file that is no image at all says it is not a PDF or an image.
- **Images added together become one PDF,** one card, one page per image. The pages are in the order
  of the file names as a file manager sorts them (numbers by value: `IMG_2` before `IMG_10`, case
  ignored); equal names keep the order they came in. Drop order alone can't be relied on: browsers hand
  over a drop's files in whatever order the system lists them. PDFs in the same drop stay cards of
  their own. The card is named after the first image ("IMG_1.jpg and 2 more images"), and so is
  what comes out of it (`IMG_1-ocr.pdf`). Its status says "Ready - one PDF of 3 images", as on a
  phone the name is cut short before "and 2 more images".
- **The PDF is made in the page, by core** (`imagesToPdf` in `packages/core/src/images.ts`), in the
  background from the moment the images are added; the preview and the conversion wait for it,
  counting the images off on the card ("Making the PDF - image 2 of 3"). Cards take turns, one PDF
  made at a time, as each holds its images and its PDF in memory. If it can't be made, the card says
  so and can't be converted. From
  there it is a PDF like any other: the same preview, pipeline, summary and comparison. Nothing about
  it leaves the device, and no request is added (invariant 1).
- **Each page keeps the image's own pixels** where PDF can hold them as they are:
  - A JPEG's image data is embedded unchanged (`DCTDecode`): not decoded, not compressed again. Its
    metadata is left out: EXIF and XMP (where and when the photo was taken, the camera, a thumbnail
    that can still show what was cropped out), IPTC, MPF (other images in the file), comments and
    other makers' segments, between scans too, and anything after the image's end (some phones append
    a video there). A document has no use for them, and people sharing a scan don't expect their
    home's location inside it. The JPEG is rebuilt from what decoders read: its tables, frame and
    scans, JFIF without a thumbnail, ICC profiles and Adobe's colour transform. One that can't be
    followed to its end is decoded instead, as below, so nothing else stays.
  - A PNG without transparency at up to 8 bits a sample (grey, RGB or palette, not interlaced) keeps
    its compressed data unchanged, read with PNG's own row filters (`FlateDecode`, `Predictor 15`).
  - WebP, other PNGs (transparency, 16 bits, interlacing) and any JPEG pdf-lib can't parse are decoded
    by the browser (`createImageBitmap`), drawn over white and stored losslessly as 8-bit RGB,
    compressed with the platform's `CompressionStream`, so a lossy WebP's PDF is larger than the WebP.
    Transparent parts read as paper, as they show on a page. Not pdf-lib's `embedPng`: it decodes in
    JavaScript, which froze the page for a second or more per large photo. The image is drawn and read
    back a band of rows at a time with a pause between bands (`readRgb`, as rendering does): the page
    keeps responding, and no canvas is the image's full size, which WebKit draws blank past 4096 x 4096.
- **The right way up:** a JPEG's EXIF orientation (all 8, mirrored ones too) is applied with the
  matrix that draws the image on its page, not by turning its pixels, so it stays the same JPEG. The
  page is the image's size as seen, with no `/Rotate`. Images the browser decodes come out upright
  already (`imageOrientation: 'from-image'`).
- **Page size from the image's resolution:** JFIF's density, else EXIF's resolution, else a PNG's
  `pHYs`. A recorded resolution of 72 dpi or less is taken as unknown: it is what phones and editors
  write when they know nothing, and ADR 38 reads pages that coarse as backgrounds. Unknown means 300
  dpi, what scanners default to and what pages are read at, so the image is read pixel for pixel
  (ADR 38's scan resolution is measured from the page as for any scan). A page side is kept within 200
  inches (14,400 points), the most readers accept.
- **Same images, same bytes:** the PDF is saved without dates or a producer, so adding the same images
  again makes the same file, and an interrupted job resumes (ADR 4). Its saved pages are kept with the
  card's name (ADR 47), so its row in the unfinished list says which images to add again. A card added
  again from the language hint ("Convert again in ...") keeps that name and the images' size.
- **The usage event is unchanged** (ADR 13): a job from images counts as any other, with the size of the
  PDF made from them. Telling image jobs apart would mean a new field, which needs its own decision.
  The summary compares the result with the images as added, not with the PDF made from them.

## Consequences

- A 12-megapixel phone photo with no recorded resolution becomes a 13.4 x 10 inch page (4032 x 3024
  pixels at 300 dpi). Readers fit it to the screen, and printing scales it, but its paper size is not
  that of the document photographed: that can't be known from the photo.
- Phone photos are read as they are: no cropping to the page, no perspective correction, no
  brightening. Photos taken at an angle or in poor light read worse than flat scans.
- The images are read into memory with the PDF made from them, about twice their size while it is
  made, then the PDF alone.
- Browsers that add noise to what a canvas reads back (Brave, Firefox resisting fingerprinting) make
  a different PDF from the same WebP or transparent PNG in each session, so such a job can't resume
  there. JPEGs and other PNGs aren't decoded, so they resume anywhere.
- A PNG kept as it is is not decompressed to check it: a damaged one draws as a blank or partial page,
  as it would in a browser.
- PNG's own orientation (`eXIf`) and EXIF in WebP or PNG are not read for the page size; WebP's
  orientation is applied by the browser's decoder.
- All the images of one drop become one PDF; to get a PDF for each, add them one at a time.
- One image that can't be read stops its whole PDF: its card names the image and says to add the
  others again without it. Leaving it out silently would make a PDF with a page missing.
- Unit tests build JPEG headers and PNGs byte by byte (`packages/core/test/images.test.ts`); the e2e
  test draws its images in the browser (`e2e/images.spec.ts`). No real photo or scan is committed.
