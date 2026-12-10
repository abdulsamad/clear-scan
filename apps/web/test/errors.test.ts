import { OcrError } from '@clearscan/core';
import { describe, expect, it, vi } from 'vitest';
import { CONVERT_FAILED, isOcrError, logError, SAMPLE_FAILED, userMessage } from '../src/errors';

describe('userMessage', () => {
  it("shows core's own words for the failures it wrote for people", () => {
    for (const error of [
      new OcrError('This PDF has no pages.', 'unreadable'),
      new OcrError(
        "This PDF is encrypted in a way that can't be opened here. Remove the protection and try again.",
        'encrypted',
      ),
      new OcrError("That password doesn't open this PDF.", 'wrong-password'),
      new OcrError(
        "Couldn't download the OCR engine. Check your internet connection, then try again.",
        'engine',
      ),
    ]) {
      expect(isOcrError(error)).toBe(true);
      expect(userMessage(error, CONVERT_FAILED)).toBe(error.message);
    }
  });

  it('never shows an internal message: the general one for what the person was doing instead', () => {
    // Messages seen on the card before (QA files g07, s14, f03, WebKit huge pages, deep page trees).
    const internal = [
      new Error('Expected instance of t, but got instance of undefined'),
      new Error('`index` must be at least 0 and at most 1, but was actually 2'),
      new RangeError('Maximum call stack size exceeded'),
      new Error('File could not be read! Code=0'),
      new Error('Failed to parse PDF document (line:92 col:564 offset=40006): No PDF header found'),
      new TypeError("null is not an object (evaluating 'e.postMessage')"),
      new DOMException('The object can not be found here.', 'NotFoundError'),
      'a string',
      undefined,
    ];
    for (const error of internal) {
      expect(isOcrError(error)).toBe(false);
      expect(userMessage(error, CONVERT_FAILED)).toBe(CONVERT_FAILED);
      expect(userMessage(error, SAMPLE_FAILED)).toBe(SAMPLE_FAILED);
    }
  });

  it('falls back when a core error has no words', () => {
    expect(userMessage(new OcrError('', 'unreadable'), CONVERT_FAILED)).toBe(CONVERT_FAILED);
  });
});

describe('logError', () => {
  it("logs the library's own message with the error people saw", () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const parser = new Error('Failed to parse PDF document (line:92 col:564 offset=40006)');
    const shown = new OcrError("This PDF can't be read.", 'unreadable', { cause: parser });
    logError(shown);
    expect(spy).toHaveBeenLastCalledWith(shown, '\nCaused by:', parser);
    logError(parser);
    expect(spy).toHaveBeenLastCalledWith(parser);
    spy.mockRestore();
  });
});
