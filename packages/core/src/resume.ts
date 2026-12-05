// A light entry point (`@clearscan/core/resume`) for the page to list and forget saved work at load
// (ADR 47). store.ts imports only types, so this never pulls in pdf.js, pdf-lib or Tesseract.js.
export { forgetJob, type UnfinishedJob, unfinishedJobs } from './store';
