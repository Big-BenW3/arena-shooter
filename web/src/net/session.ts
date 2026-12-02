/**
 * Laptop resume credentials (sessionStorage).
 *
 * A `welcome` (from createRoom / joinRoom / resume) carries a fresh
 * single-flight `resumeToken`. Navigating lobby.html → game.html destroys the
 * socket, so the laptop stashes the credential trio here and the game page
 * replays it as its first `resume` frame. Each new welcome ROTATES the token,
 * so this store is rewritten on every welcome — an old token is consumed the
 * moment it is used, and replaying one can only fail.
 *
 * sessionStorage is the right home: it survives same-tab navigation (that is
 * the whole point) and dies with the tab, so a dead token can never leak into
 * a new session.
 */
import { LIMITS } from '@arena/shared';

const KEY_TOKEN = 'arena.resumeToken';
const KEY_PLAYER = 'arena.playerId';
const KEY_ROOM = 'arena.roomCode';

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
    const token = sessionStorage.getItem(KEY_TOKEN);
    const playerId = sessionStorage.getItem(KEY_PLAYER);
    const roomCode = sessionStorage.getItem(KEY_ROOM);
    if (token === null || playerId === null || roomCode === null) return null;
    const creds = { resumeToken: token, playerId, roomCode };
    return isCredential(creds) ? creds : null;
  } catch {
    return null;
  }
}

/** Persist credentials from a `welcome` (rotating the token). Silently ignored
 *  if unusable — a half-welcome must never poison the next reconnect. */
export function saveCredentials(creds: ResumeCredentials): void {
  if (!isCredential(creds)) return;
  try {
    sessionStorage.setItem(KEY_TOKEN, creds.resumeToken);
    sessionStorage.setItem(KEY_PLAYER, creds.playerId);
    sessionStorage.setItem(KEY_ROOM, creds.roomCode);
  } catch {
    /* storage unavailable — this socket still works, we just can't resume */
  }
}

/** Forget the session. Called once the binding is unrecoverable
 *  (`sessionEnded`, hard error): replaying a dead token can only fail. */
export function clearCredentials(): void {
  try {
    sessionStorage.removeItem(KEY_TOKEN);
    sessionStorage.removeItem(KEY_PLAYER);
    sessionStorage.removeItem(KEY_ROOM);
  } catch {
    /* ignore */
  }
}