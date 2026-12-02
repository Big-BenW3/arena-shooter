/**
 * Plain-language failure copy for the controller.
 *
 * The server answers a rejected attach with `error` (code + message) or ends a
 * session with `sessionEnded` (reason). Those codes are server strings, so the
 * mobile UI translates them into something a person holding a phone can act on
 * WITHOUT a console: what happened, and whether re-scanning the QR or re-dialing
 * the server is the next move.
 *
 * Unknown codes fall back to the server's own `message` (the protocol contract
 * says a client must handle an unknown code by showing `message` and treating it
 * as a soft failure) and stay retryable — a new code must never look like a dead
 * pairing, or a phone that could recover stops trying.
 *
 * No DOM, no timers: everything here is data, so it is unit-testable.
 */
import type { SessionEndedReason } from '@arena/shared';

/** Where the phone is, in words. Mirrors `Hud`'s status set. */
export type FailStatus = 'expired' | 'waiting' | 'unreachable' | 'ended' | 'fatal';

export interface Failure {
  status: FailStatus;
  /** Headline on the diagnostic bar (and the overlay when `fatal`). */
  title: string;
  /** Secondary line: the server's own words, or a next-step hint. */
  detail?: string;
  /** May a RETRY dial succeed? (false = the pairing is dead, re-scan instead) */
  retry: boolean;
  /** Take over the whole screen with this? */
  fatal: boolean;
}

/** Pairing is unrecoverable: no retry, only a fresh QR scan. */
const RESCAN: ReadonlySet<string> = new Set(['bad_token', 'gone', 'no_room', 'resume_failed']);

/** True when this rejection can never be retried on this pairing. */
export function isPairingDead(code: string): boolean {
  return RESCAN.has(code);
}

/**
 * The controller page was opened with NO pairing token in the URL — a bookmark,
 * a hand-typed address, a QR that encoded the page but not `?token=…`.
 *
 * This used to dial anyway (`hello` with `token: ''`), which the server rejects
 * at its validation gate with `bad_message`. The controller treated that as a
 * RECOVERABLE error, showed the message for five seconds and then fell back to
 * "connecting…" — and since nothing ever re-sent the greeting, the phone sat on
 * "connecting" forever. Detect it locally and say so before dialing.
 */
export function noPairingCodeFailure(): Failure {
  return {
    status: 'fatal',
    title: 'No pairing code — scan the QR on your computer',
    detail: 'Open the QR code on the lobby screen of your computer and scan it with your camera.',
    retry: false,
    fatal: true,
  };
}

/** A token that no valid pairing token could ever look like (empty, truncated
 *  in the QR, or absurdly long). Same destination as noPairingCodeFailure. */
export function malformedPairingCodeFailure(): Failure {
  return {
    status: 'expired',
    title: 'Pairing code is incomplete — re-scan the QR',
    detail: 'The code in the link is not a whole pairing code; scan the QR again.',
    retry: false,
    fatal: true,
  };
}

/**
 * A rejection that arrived BEFORE any `welcome` — i.e. the server refused to
 * bind this phone at all. The socket stays open but the greeting is never
 * re-sent (the connection wrapper only sends it on open), so the only honest
 * options are to stop and say why. Codes the server documents:
 * `bad_json`, `bad_message`, `bad_token`, `gone`, `resume_failed`.
 */
export function attachFailure(code: string, message: string): Failure {
  switch (code) {
    case 'bad_token':
      return {
        status: 'expired',
        title: 'Pairing code expired — re-scan the QR',
        detail: 'The code on the QR is single-use: it was already scanned, or it timed out.',
        retry: false,
        fatal: true,
      };
    case 'gone':
      return {
        status: 'expired',
        title: 'This game session has ended — re-scan the QR',
        detail: message,
        retry: false,
        fatal: true,
      };
    case 'no_room':
      return {
        status: 'expired',
        title: 'That room no longer exists — re-scan the QR',
        detail: message,
        retry: false,
        fatal: true,
      };
    case 'resume_failed':
      return {
        status: 'expired',
        title: 'Session expired — re-scan the QR',
        detail: 'This phone was disconnected for too long to pick the game back up.',
        retry: false,
        fatal: true,
      };
    case 'bad_role':
    case 'not_bound':
      return {
        status: 'fatal',
        title: 'This phone is already connected to a game',
        detail: message,
        retry: false,
        fatal: true,
      };
    case 'bad_json':
    case 'bad_message':
      return {
        status: 'waiting',
        title: 'The game server refused this pairing code',
        detail: message,
        retry: true,
        fatal: false,
      };
    default:
      // New/unknown code: keep the server's words and stay retryable.
      return {
        status: 'waiting',
        title: message || `Server refused (${code}) — try again`,
        retry: true,
        fatal: false,
      };
  }
}

/** Why a live session stopped. All of these mean "re-scan": there is nothing
 *  left to resume into. */
export function sessionEndedFailure(reason: SessionEndedReason): Failure {
  switch (reason) {
    case 'serverRestart':
      return {
        status: 'ended',
        title: 'The game server restarted — re-scan the QR',
        detail: 'Create or join a new room on your computer, then scan again.',
        retry: false,
        fatal: false,
      };
    case 'roomClosed':
      return {
        status: 'ended',
        title: 'The game room was closed',
        detail: 'The laptop left. Scan a new QR to keep playing.',
        retry: false,
        fatal: false,
      };
    case 'kicked':
      return {
        status: 'ended',
        title: 'Another phone took over this player',
        detail: 'One controller per player. Re-scan the QR to take it back.',
        retry: false,
        fatal: false,
      };
    case 'idleTimeout':
      return {
        status: 'ended',
        title: 'Session timed out — re-scan the QR',
        detail: 'Too long with no input.',
        retry: false,
        fatal: false,
      };
    default:
      return {
        status: 'ended',
        title: 'Session ended — re-scan the QR',
        retry: false,
        fatal: false,
      };
  }
}