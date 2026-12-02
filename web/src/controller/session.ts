/**
 * Phone-controller session store.
 *
 * The pairing token from the QR URL is **single-use** — it can only ever be
 * presented once, inside the first `hello`. To survive a dropped socket we keep
 * the *resume* credentials that arrive in every `welcome`: a freshly minted
 * `resumeToken` plus the `playerId` / `roomCode` it re-binds to.
 *
 * On any later socket open we send `resume` with those instead of replaying the
 * pairing token. `sessionStorage` is the right home: it survives a reload of the
 * controller page (a tunnel blip that costs us the document) but dies with the
 * tab, so a dead token can never leak into a new session.
 */
import { LIMITS } from '@arena/shared';

const KEY = 'arena.controllerResume';

/** Everything a later `resume` frame needs. */
export interface ResumeCredentials {
  resumeToken: string;
  playerId: string;
  roomCode: string;
}

function isCredential(v: unknown): v is ResumeCredentials {
  if (typeof v !== 'object' || v === null) return false;
  const { resumeToken, playerId, roomCode } = v as Record<string, unknown>;
  return (
    typeof resumeToken === 'string' &&
    resumeToken.length >= LIMITS.TOKEN_MIN &&
    resumeToken.length <= LIMITS.TOKEN_MAX &&
    typeof playerId === 'string' &&
    playerId.length >= LIMITS.PLAYER_ID_MIN &&
    playerId.length <= LIMITS.PLAYER_ID_MAX &&
    typeof roomCode === 'string' &&
    roomCode.length >= LIMITS.ROOM_CODE_MIN &&
    roomCode.length <= LIMITS.ROOM_CODE_MAX
  );
}

/** Read stored credentials, or null if there is no usable session. Never throws
 *  (private-mode browsers can refuse sessionStorage entirely). */
export function loadCredentials(): ResumeCredentials | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isCredential(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Persist credentials from a `welcome`. Silently ignored if unusable — a
 *  half-welcome must never poison the next reconnect. */
export function saveCredentials(creds: ResumeCredentials): void {
  if (!isCredential(creds)) return;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(creds));
  } catch {
    /* storage unavailable — this socket still works, we just can't resume */
  }
}

/** Forget the session. Called once the pairing is unrecoverable (hard error,
 *  `sessionEnded`): replaying a consumed token can only fail. */
export function clearCredentials(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}