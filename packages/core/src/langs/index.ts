// Lightweight entry point (no pdf.js / Tesseract): safe to import on page load.
export { BUNDLED_LANGUAGES, DEFAULT_LANGUAGES, LANGUAGES, modelsFor, VERTICAL_MODELS } from './catalog';
export { allLanguages, type LanguageInfo, languageInfo, MODEL_CDN_URL } from './models';
