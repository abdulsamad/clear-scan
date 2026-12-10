import { describe, expect, it } from 'vitest';
import { expandTemplates, wikitextToTruth } from './wikitext';

const page = (body: string, header = '') =>
  `<noinclude><pagequality level="4" user="X" />${header}</noinclude>${body}<noinclude>{{rule}}</noinclude>`;

describe('expandTemplates', () => {
  it('keeps the text of layout templates, nested ones too', () => {
    expect(expandTemplates('{{c|{{u|TABLE OF CONTENTS}}}}')).toBe('TABLE OF CONTENTS');
    expect(expandTemplates('{{fsx|85%|THE UNDER SECRETARY}}')).toBe('THE UNDER SECRETARY');
  });
  it('skips named settings', () => {
    expect(expandTemplates('{{right|offset=3em|Yours sincerely,}}')).toBe('Yours sincerely,');
  });
  it('keeps what was printed, not the correction', () => {
    expect(expandTemplates('{{sic|monitered|monitored}}')).toBe('monitered');
  });
  it('drops handwriting, keeps typed notes', () => {
    expect(expandTemplates('{{tooltip|"4-40"|"Penciled in"}}')).toBe('');
    expect(expandTemplates('{{tooltip|and British|inserted}}')).toBe('');
    expect(expandTemplates('{{tooltip|NOT SENT|Typed vertically along the strip}}')).toBe('NOT SENT');
    // The note places handwriting beside a typed word: the word stays.
    expect(expandTemplates('the {{tooltip|Gergen|B^ written above}} run')).toBe('the Gergen run');
  });
  it('throws on a template it does not know', () => {
    expect(() => expandTemplates('{{mystery|x}}')).toThrow('unhandled template {{mystery}}');
  });
});

describe('wikitextToTruth', () => {
  it('keeps the printed header and reports the proofreading level', () => {
    expect(wikitextToTruth(page('Text.', '{{center|- 9 -}}'))).toEqual({ truth: '- 9 -\nText.', quality: 4 });
  });
  it('moves footnotes to the foot of the page', () => {
    expect(wikitextToTruth(page('Control tower.<ref>The basic duty.</ref>\n\nThe flight.')).truth).toBe(
      'Control tower.\nThe flight.\nThe basic duty.',
    );
  });
  it('drops a handwritten signature and its image', () => {
    const raw = page(
      'Yours,\n{{SigR|image=[[File:Name signature.jpg|Name|150px]]|sigtxt1=Name}}\nThe President',
    );
    expect(wikitextToTruth(raw).truth).toBe('Yours,\nThe President');
  });
  it('numbers lists as printed and unwraps links', () => {
    expect(wikitextToTruth(page('# From [[Author:Lothian|Lord Lothian]],\n# Draft.\nEnd')).truth).toBe(
      '1. From Lord Lothian,\n2. Draft.\nEnd',
    );
  });
  it('breaks lines at <br>, <br/> and </br>', () => {
    expect(
      wikitextToTruth(page('{{block center|DEPARTMENT OF STATE</br>ASSISTANT<br/>SECRETARY<BR>X}}')).truth,
    ).toBe('DEPARTMENT OF STATE\nASSISTANT\nSECRETARY\nX');
  });
  it('keeps the text after a self-closing <ref/>', () => {
    expect(wikitextToTruth(page('Alpha<ref name="a"/> beta gamma.<ref>Note.</ref>')).truth).toBe(
      'Alpha beta gamma.\nNote.',
    );
  });
  it('unwraps a link inside a template', () => {
    expect(wikitextToTruth(page('{{c|[[Author:Adolf Berle|Mr. Berle]]}}')).truth).toBe('Mr. Berle');
  });
  it('decodes entities', () => {
    expect(wikitextToTruth(page('A&nbsp;&amp;&nbsp;B &#8212; &mdash; &#x41;')).truth).toBe(
      'A & B \u2014 \u2014 A',
    );
  });
  it('refuses pages with a table or a picture', () => {
    expect(() => wikitextToTruth(page('{| class="x"\n| a\n|}'))).toThrow('table or a picture');
    expect(() => wikitextToTruth(page('[[File:Map.png|600px]]'))).toThrow('table or a picture');
  });
});
