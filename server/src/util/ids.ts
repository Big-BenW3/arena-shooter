/** ID / code / token generation. */
import { randomUUID, randomBytes } from 'node:crypto';

/** Unambiguous room-code alphabet (no 0/O/1/I). */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** Short, easy-to-share, uppercase room code. */
export function makeRoomCode(len = 4): string {
  let out = '';
  const bytes = randomBytes(len);
  for (let i = 0; i < len; i++) {
    out += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return out;
}

/** Opaque player id. Never derived from client input. */
export function makePlayerId(): string {
  return 'p_' + randomUUID();
}

/**
 * Pairing token: hard-to-guess, single-use. 32 bytes of CSPRNG, url-safe.
 * The binding (token -> playerId) is held server-side in PairingService, so
 * the token itself carries no authority beyond being a lookup key.
 */
export function makePairingToken(): string {
  return randomBytes(32).toString('base64url');
}
