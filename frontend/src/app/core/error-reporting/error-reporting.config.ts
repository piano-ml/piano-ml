import { HttpContextToken } from '@angular/common/http';
import { InjectionToken } from '@angular/core';
import { environment } from '../../../environments/environment';

/** Error reporting (issue #409): off in local dev and unit tests, on in production builds. */
export interface ErrorReportingConfig {
  enabled: boolean;
  /** Reports sent per page load at most */
  maxPerPage: number;
  /** An identical report within this delay is dropped */
  dedupMs: number;
}

export const ERROR_REPORTING_CONFIG = new InjectionToken<ErrorReportingConfig>('ERROR_REPORTING_CONFIG', {
  factory: () => ({ enabled: environment.errorReporting, maxPerPage: 20, dedupMs: 10_000 }),
});

/**
 * "Xbot/1.0" or "Xbot;", the usual crawler words, a few crawlers without them, and the contact URL crawlers put in
 * their User-Agent ("+http://www.google.com/bot.html"). Not a bare "bot": phones like the CUBOT X50 have one.
 * The same rule as the backend's CrawlerUserAgents.
 */
const CRAWLER = /bot[/;]|crawler|spider|slurp|mediapartners|facebookexternalhit|google-inspectiontool|bingpreview|\+https?:\/\//i;

/**
 * Whether a User-Agent is a crawler (Googlebot, Bingbot...): crawlers render pages with tight time and request
 * budgets, so their failed fetches are noise, not errors users meet. Their errors are not reported.
 */
export function isCrawler(userAgent: string | null | undefined): boolean {
  return !!userAgent && CRAWLER.test(userAgent);
}

/** A stack frame: "at fn (url:1:2)" (Chrome) or "fn@url:1:2" (Firefox, Safari). */
const STACK_FRAME = /^\s*at\s|@/;

/** The schemes of browser extension scripts: Chrome and Edge, Firefox, Safari. */
const EXTENSION_URL = /\b(?:chrome|moz|safari(?:-web)?)-extension:\/\//;

/**
 * Whether an error was thrown by a browser extension's script running in the page (it hooks XMLHttpRequest, say,
 * and fails on our responses): its first stack frame is an extension URL. Nothing the app can fix, so not reported.
 * An error thrown in the app's code, even when an extension called it, still is.
 */
export function isFromExtension(stack: string | null | undefined): boolean {
  const firstFrame = (stack ?? '').split('\n').find(line => STACK_FRAME.test(line));
  return !!firstFrame && EXTENSION_URL.test(firstFrame);
}

/** Set on requests whose failure must not be reported: the reports themselves, the admin error pages. */
export const SKIP_ERROR_REPORT = new HttpContextToken<boolean>(() => false);

/** Query parameter names removed from reported URLs, whatever their case (the backend scrubs them too). */
const SENSITIVE_PARAMS = new Set(['code', 'key', 'sig', 'otp', 'pwd', 'jwt', 'state', 'email']);
const SENSITIVE_FRAGMENTS = ['token', 'password', 'passwd', 'secret', 'auth', 'session', 'signature', 'apikey', 'api_key', 'credential'];

export function isSensitiveParam(name: string): boolean {
  const lower = name.toLowerCase();
  return SENSITIVE_PARAMS.has(lower) || SENSITIVE_FRAGMENTS.some(f => lower.includes(f));
}

/** The URL without credentials, fragment and sensitive query parameters. Never throws. */
export function sanitizeUrl(url: string): string {
  try {
    const parsed = new URL(url, 'http://relative.invalid');
    parsed.username = '';
    parsed.password = '';
    parsed.hash = '';
    for (const name of [...parsed.searchParams.keys()]) {
      if (isSensitiveParam(name)) {
        parsed.searchParams.delete(name);
      }
    }
    const result = parsed.toString();
    return parsed.origin === 'http://relative.invalid' ? result.substring('http://relative.invalid'.length) : result;
  } catch {
    return url.split(/[?#]/)[0];
  }
}
