# 5. Extra language models from jsDelivr under a path-scoped CSP - GO

Date: 2026-11-27 - Status: accepted - Spike: `tools/spikes/csp.spike.ts`

## Measured (Chromium, Firefox, WebKit - identical results)

Policy: `connect-src 'self' blob: data: https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@<commit>/`

| Request                                                     | Result                          |
| ----------------------------------------------------------- | ------------------------------- |
| Model from the allowed folder, with correct SRI `integrity` | Loaded (1.13 MB)                |
| Same model, wrong `integrity`                               | Rejected                        |
| Another jsDelivr path (`/npm/pdf-lib/...`)                  | Blocked, CSP violation reported |
| Another host (`example.com`)                                | Blocked, CSP violation reported |

## Decision

M3 fetches non-bundled models with `fetch(url, { integrity })` from the commit-pinned folder, with hashes
from the committed manifest. The CSP allows that single folder and nothing else on jsDelivr.
