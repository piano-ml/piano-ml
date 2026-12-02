import { cappedAcceptLanguage, MAX_ACCEPT_LANGUAGES } from './accept-language.interceptor';

const TWELVE = ['fr-FR', 'fr', 'en-US', 'en', 'de-DE', 'de', 'es-ES', 'es', 'it-IT', 'it', 'pt', 'nl'];

describe('cappedAcceptLanguage', () => {
  it('leaves the browser header alone up to the limit', () => {
    expect(cappedAcceptLanguage([])).toBeNull();
    expect(cappedAcceptLanguage(TWELVE.slice(0, MAX_ACCEPT_LANGUAGES))).toBeNull();
  });

  it('keeps the first languages, in order, past the limit', () => {
    expect(cappedAcceptLanguage(TWELVE)).toBe('fr-FR,fr,en-US,en,de-DE,de,es-ES,es,it-IT,it');
  });

  it('skips the tags a CORS-safelisted header cannot hold, and the repeated ones', () => {
    const languages = ['fr', 'fr', 'x_bad', 'en;q=1', ...TWELVE.slice(2)];
    expect(cappedAcceptLanguage(languages)).toBe('fr,en-US,en,de-DE,de,es-ES,es,it-IT,it,pt');
  });

  it('stops before the header is too long to stay CORS-safelisted', () => {
    const long = Array.from({ length: 12 }, (_, i) => `zh-Hant-TW-x-private${i}`);
    const header = cappedAcceptLanguage(long)!;
    expect(header.length).toBeLessThanOrEqual(128);
    expect(header.split(',')).toEqual(long.slice(0, header.split(',').length));
  });

  it('sends nothing when no tag can be sent', () => {
    expect(cappedAcceptLanguage(Array(11).fill('?'))).toBeNull();
  });
});
