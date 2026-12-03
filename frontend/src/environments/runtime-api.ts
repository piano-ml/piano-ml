/**
 * The API base URL is chosen when the container starts, not when the image is built: the same image serves
 * pianoml.org (Cloud Run) and other deployments (docker-compose).
 *
 * - On the SSR server, from the API_URL environment variable.
 * - In the browser, from the <meta name="pianoml-api"> tag the SSR server adds to every HTML page (server.ts).
 *
 * Without either, the build-time default is kept.
 */
export const API_URL_META = 'pianoml-api';

export function runtimeApiUrl(fallback: string): string {
  const meta = globalThis.document?.querySelector(`meta[name="${API_URL_META}"]`)?.getAttribute('content');
  if (meta) return meta;
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env?.['API_URL'] || fallback;
}

/** The <meta> tag carrying the API URL, for the SSR server to add to its HTML pages. */
export function apiUrlMetaTag(url: string): string {
  const escaped = url.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  return `<meta name="${API_URL_META}" content="${escaped}">`;
}
