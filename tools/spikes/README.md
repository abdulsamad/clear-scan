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
