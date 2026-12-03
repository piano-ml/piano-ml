import { isPlatformBrowser } from '@angular/common';
import { HttpInterceptorFn } from '@angular/common/http';
import { inject, InjectionToken, PLATFORM_ID } from '@angular/core';
import { environment } from '../../../environments/environment';

/** The most languages sent: Tomcat's default limit, past which it answers 500 (the backend raises it too). */
export const MAX_ACCEPT_LANGUAGES = 10;

/**
 * Longest value that keeps `Accept-Language` a CORS-safelisted header: longer, every simple GET would need a
 * preflight.
 */
const MAX_SAFELISTED_LENGTH = 128;

/** The characters a CORS-safelisted `Accept-Language` may hold. */
const SAFELISTED_TAG = /^[0-9A-Za-z-]+$/;

/** The browser's preferred languages, most wanted first; `navigator.languages`, a token for the tests. */
export const BROWSER_LANGUAGES = new InjectionToken<() => readonly string[]>('BROWSER_LANGUAGES', {
  factory: () => () => globalThis.navigator?.languages ?? [],
});

/**
 * An `Accept-Language` value for browsers set up with more languages than the backend accepts, or null when the
 * browser's own header can be left as it is. Keeps the first languages, in order, without q-values (equal
 * qualities keep their order on the backend), within the limits of a CORS-safelisted header.
 */
export function cappedAcceptLanguage(languages: readonly string[]): string | null {
  if (languages.length <= MAX_ACCEPT_LANGUAGES) {
    return null;
  }
  const kept: string[] = [];
  for (const tag of languages) {
    if (kept.length === MAX_ACCEPT_LANGUAGES) break;
    if (!SAFELISTED_TAG.test(tag) || kept.includes(tag)) continue;
    if ([...kept, tag].join(',').length > MAX_SAFELISTED_LENGTH) break;
    kept.push(tag);
  }
  return kept.length ? kept.join(',') : null;
}

/**
 * Caps the `Accept-Language` of the API calls at {@link MAX_ACCEPT_LANGUAGES} languages. CORS preflights keep
 * the browser's full header (no script can change them): the backend accepting more locales is the actual fix.
 */
export const acceptLanguageInterceptor: HttpInterceptorFn = (req, next) => {
  if (!isPlatformBrowser(inject(PLATFORM_ID)) || !req.url.startsWith(environment.api)
    || req.headers.has('Accept-Language')) {
    return next(req);
  }
  const header = cappedAcceptLanguage(inject(BROWSER_LANGUAGES)());
  return next(header ? req.clone({ setHeaders: { 'Accept-Language': header } }) : req);
};
