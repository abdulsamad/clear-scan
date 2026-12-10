import { describe, expect, it } from 'vitest';
import { linkedLanguages, MAX_LANGUAGES } from '../src/languages';

describe('linkedLanguages (a guide links to the tool with its languages, ADR 54)', () => {
  it('takes the languages a link names, in its order', () => {
    expect(linkedLanguages('?lang=hin,eng')).toEqual(['hin', 'eng']);
    expect(linkedLanguages('?x=1&lang=ben')).toEqual(['ben']);
  });

  it('leaves out codes it does not know and repeats, and keeps at most the usual number', () => {
    expect(linkedLanguages('?lang=hin,xx,hin,<b>')).toEqual(['hin']);
    expect(linkedLanguages('?lang=eng,fra,deu,spa,ita')).toHaveLength(MAX_LANGUAGES);
  });

  it('takes only languages the site hosts: the others come from jsDelivr once the visitor picks them', () => {
    expect(linkedLanguages('?lang=hin,mar')).toEqual(['hin']);
    expect(linkedLanguages('?lang=khm,amh')).toBeNull();
  });

  it('is null without a language it knows, so the visitor keeps their own choice', () => {
    expect(linkedLanguages('')).toBeNull();
    expect(linkedLanguages('?lang=')).toBeNull();
    expect(linkedLanguages('?lang=klingon')).toBeNull();
  });
});
