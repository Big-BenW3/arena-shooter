/**
 * Which server is this phone dialing?
 *
 * The connection wrapper in `../net/Connection` builds the socket URL itself and
 * keeps it private, and it may THROW synchronously when the value is not a
 * `ws://` / `wss://` URL (an empty `VITE_SERVER_URL`, an `https://` typo, a bare
 * path…). A throw out of `Connection.connect()` unwinds the whole controller
 * bootstrap, leaving the HUD frozen on its initial "connecting…" — one of the
 * ways a real phone test ends up "stuck on connecting" with nothing on screen.
 *
 * This module mirrors that derivation so the controller can:
 *   - name the endpoint on the diagnostic bar (the user must be able to see
 *     WHAT it is dialing, not just that dialing is happening);
 *   - spot a URL that cannot be dialed BEFORE trying, and say so.
 *
 * It deliberately has no DOM dependency so it stays unit-testable.
 */

/** Same default as `../net/Connection` — the phone's own machine in a real
 *  phone test, which is exactly the failure this bar exists to expose. */
export const DEFAULT_SERVER_URL = 'ws://localhost:8080';

/**
 * The WebSocket URL `Connection` will dial, derived from `VITE_SERVER_URL`
 * exactly the way `Connection`'s constructor does it (including the `??`, which
 * does NOT catch an empty string — `'' + '/ws'` is a relative URL the browser
 * refuses, and that refusal is the whole bug).
 *
 * `configured` is injectable so the derivation is unit-testable without a Vite
 * build; the live call reads `import.meta.env` (optional chaining keeps this
 * importable from a plain runtime where `import.meta.env` does not exist).
 */
export function serverSocketUrl(configured?: string): string {
  const raw: string = configured ?? import.meta.env?.VITE_SERVER_URL ?? DEFAULT_SERVER_URL;
  return raw.replace(/\/$/, '') + '/ws';
}

/** A URL the WebSocket constructor will accept: a ws/wss scheme with a host. */
export function isDialableUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === 'ws:' || u.protocol === 'wss:') && u.hostname.length > 0;
  } catch {
    return false;
  }
}

/**
 * Short form for the pill: drop the scheme and the `/ws` path, keep the host
 * (that is the part a user can check against their deploy). Left-truncated when
 * long so the domain's tail — the identifying part — is never the part cut.
 */
export function describeUrl(url: string): string {
  let host = url;
  try {
    const u = new URL(url);
    host = u.host || u.pathname;
  } catch {
    host = url;
  }
  host = host.replace(/\/+$/, '');
  if (host.length > 30) host = `…${host.slice(host.length - 29)}`;
  return host;
}