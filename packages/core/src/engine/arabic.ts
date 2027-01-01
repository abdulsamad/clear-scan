// Tesseract often reads the Arabic comma, semicolon and question mark as the English ones (ADR 81).

/** Languages whose reading is corrected: those measured to gain from it, and Persian, which shares the marks. */
const LANGUAGES = new Set(['ara', 'fas', 'urd']);

export const usesArabicMarks = (languages: readonly string[]): boolean =>
  languages.some((code) => LANGUAGES.has(code));

const ARABIC_MARK: Readonly<Record<string, string>> = { ',': '\u060C', ';': '\u061B', '?': '\u061F' };
const ARABIC = /\p{Script_Extensions=Arabic}/u;
/** Invisible directional marks, which Tesseract may put in a word of its text or of its PDF layer. */
const DIRECTION = /[\u200E\u200F\u061C]/g;
/** A letter or vowel mark, then an English mark that no digit follows. */
const MARK_AFTER_LETTER = /([\p{L}\p{M}])([\u200E\u200F\u061C]*)([,;?])(?![\u200E\u200F\u061C]*\p{Nd})/gu;
/** A web or e-mail address, which may hold Arabic letters itself, or the end of one (`?name=`). */
const ADDRESS = /:\/\/|@|www\.|[a-z0-9-]\.[a-z]{2,}|\?[\w-]+=/i;

/**
 * `text` with the English marks right after an Arabic-script letter or vowel mark replaced by the Arabic
 * ones. Only the word around a mark decides, and no character is added or removed, so a whole page, a
 * word of the PDF layer and a doubtful word are all corrected alike.
 */
export const withArabicMarks = (text: string): string =>
  text.replace(/\S+/g, (word) =>
    ADDRESS.test(word.replace(DIRECTION, ''))
      ? word
      : word.replace(MARK_AFTER_LETTER, (found, letter: string, direction: string, mark: string) =>
          ARABIC.test(letter) ? `${letter}${direction}${ARABIC_MARK[mark]}` : found,
        ),
  );
