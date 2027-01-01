// Which errors people see. Core marks the failures it has written for people as `OcrError` (plain
// English: what happened and what to do). Every other error - a parser's offsets, a library's
// internal checks, a stack overflow - says nothing useful to the person whose file it was: it goes
// to the console, and the card shows the general message for what they were doing instead.

/**
 * Shown when converting a file fails for a reason core did not describe. It does not blame the file:
 * the cause may as well be ours, or a passing one such as memory, so trying again comes first (ADR 25).
 */
export const CONVERT_FAILED =
  'Something went wrong while converting this file. Try again. If it keeps failing, open it in a PDF reader, save a new copy from there and try that.';

/** Shown when images can't be made into a PDF for a reason core did not describe (ADR 50). */
export const IMAGES_FAILED =
  "Couldn't make a PDF of these images. Try again. If it keeps failing, save them as JPG or PNG and add those.";

/** Shown when trying a few pages fails for a reason core did not describe. */
export const SAMPLE_FAILED = "Couldn't try these pages. Pick others to try, or convert the whole file.";

/** Shown when a file can't be saved without its password for a reason core did not describe (ADR 82). */
export const UNPROTECT_FAILED =
  "Couldn't remove the password. Try again. If it keeps failing, the file may have been moved or changed: add it again.";

/**
 * Core's `OcrError`, written to be shown. Checked by name: the page loads core's code only once a
 * file arrives, so it can't hold the class to compare against.
 */
export function isOcrError(error: unknown): error is Error & { code: string } {
  return error instanceof Error && error.name === 'OcrError';
}

/**
 * Log a failure with what caused it: the library's own message (a parser's offsets, an HTTP status)
 * is in `cause`, which not every console prints. Bug reports ask for these lines.
 */
export function logError(error: unknown): void {
  const cause = error instanceof Error ? error.cause : undefined;
  if (cause === undefined) console.error(error);
  else console.error(error, '\nCaused by:', cause);
}

/** Log the pages a job couldn't read (ADR 28), one line each with its page number and cause. */
export function logPageFailures(failures: readonly { index: number; error: unknown }[]): void {
  for (const { index, error } of failures) {
    console.error(`Page ${index + 1} couldn't be read and was kept as it was.`);
    logError(error);
  }
}

/** The message to show for `error`: core's own words when it wrote them for people, else `fallback`. */
export function userMessage(error: unknown, fallback: string): string {
  return isOcrError(error) && error.message ? error.message : fallback;
}
