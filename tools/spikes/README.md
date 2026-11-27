# M0 spikes

Small, repeatable experiments behind the decision records in `docs/adr/0004`-`0009`. Each spike is a
harness page in `apps/web/spikes/` (served by the dev server only, never shipped) driven by a
Playwright script here. Results are saved to `results/` as JSON.

```bash
pnpm exec playwright test -c tools/spikes resume      # or: csp, skew, orientation, memory, background
SPIKE_PDF=/path/to/large-scan.pdf pnpm exec playwright test -c tools/spikes memory
```

Spikes that need a real scanned PDF read its path from `SPIKE_PDF`. Never commit such PDFs; results
contain only aggregate numbers.
