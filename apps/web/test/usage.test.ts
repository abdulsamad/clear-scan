import { describe, expect, it } from 'vitest';
import { linkedFrom } from '../src/usage';

describe('linkedFrom', () => {
  it("names our own site from a link's utm_source", () => {
    expect(linkedFrom('?utm_source=polychat&utm_medium=referral')).toBe('polychat');
    expect(linkedFrom('?lang=hin&utm_source=polychat')).toBe('polychat');
  });

  it('ignores every other address, so nothing from it is sent', () => {
    for (const search of ['', '?utm_source=', '?utm_source=newsletter', '?utm_source=polychat-user-42'])
      expect(linkedFrom(search), search).toBeUndefined();
  });
});
