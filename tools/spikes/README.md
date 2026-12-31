# M0 spikes

Small, repeatable experiments behind the decision records in `docs/adr/0004`-`0009`. Each spike is a
harness page in `apps/web/spikes/` (served by the dev server only, never shipped) driven by a
Playwright script here. Results are saved to `results/` as JSON.

```bash
pnpm exec playwright test -c tools/spikes resume      # or: csp, skew, orientation, memory, background
SPIKE_PDF=/path/to/large-scan.pdf pnpm exec playwright test -c tools/spikes memory
```

`speed` has no script: it is run by hand, as its numbers only mean something on a real computer in an
everyday browser. Run `pnpm dev`, open http://localhost:5173/spikes/speed.html and press Start. It times
drawing, cleaning and OCR at several worker counts.

Spikes that need a real scanned PDF read its path from `SPIKE_PDF`. Never commit such PDFs; results
contain only aggregate numbers.

`best-models` compares the `tessdata_best` models with the `tessdata_fast` ones we ship, on the benchmark's
pages ([ADR 2](../../docs/adr/0002-ocr-model.md)). It has no harness page: it swaps the model in the test
browser. Put the models named in `best-models.json` in `.cache/tessdata_best/<commit>/` first, from that
commit of tesseract-ocr/tessdata_best; the spike checks their SHA-256. Nothing else may run meanwhile, or the
times mean little.

```bash
pnpm bench:fetch            # or: node tools/bench/fetch.ts --full, with BEST_SET=full below
BEST_CATEGORIES=urdu,letters BEST_REPEATS=2 pnpm exec playwright test -c tools/spikes --project=chromium best-models.spike
node tools/spikes/best-models.report.ts pr --examples   # or: full
node tools/spikes/best-models.inspect.ts                # what is inside each model file
```
