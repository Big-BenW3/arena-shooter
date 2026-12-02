/**
 * Issues and validates phone-pairing tokens. SECURITY CORE (ARCHITECTURE §3):
 *  - token != room code
 *  - short-lived, single-use, hard to guess, revocable
 *  - the server alone decides which player a controller binds to; the phone
 *    cannot choose a playerId — it only presents a token, and we look up the
 *    binding here.
 */
import { makePairingToken } from '../util/ids';

interface TokenRecord {
  playerId: string;
  roomCode: string;
  expiresAt: number;
}

export class PairingService {
  private readonly tokens = new Map<string, TokenRecord>();

  constructor(private readonly ttlMs: number) {
    setInterval(() => this.sweep(), 30_000);
  }

  /** Mint a token for a specific player/room. Replaces any prior token for
   *  that player so only one is valid at a time. */
  issue(playerId: string, roomCode: string): { token: string; expiresIn: number } {
    // Revoke existing tokens for this player (re-pair flow).
    this.revokeForPlayer(playerId);
    const token = makePairingToken();
    this.tokens.set(token, {
      playerId,
      roomCode,
      expiresAt: Date.now() + this.ttlMs,
    });
    return { token, expiresIn: Math.floor(this.ttlMs / 1000) };
  }

  /** Validate + CONSUME a token (single-use). Returns the binding or null. */
  consume(token: string): { playerId: string; roomCode: string } | null {
    const rec = this.tokens.get(token);
    if (!rec) return null;
    this.tokens.delete(token); // single-use: gone whether valid or expired
    if (Date.now() > rec.expiresAt) return null;
    return { playerId: rec.playerId, roomCode: rec.roomCode };
  }

  revokeForPlayer(playerId: string): void {
    for (const [tok, rec] of this.tokens) {
      if (rec.playerId === playerId) this.tokens.delete(tok);
    }
  }

  private sweep(): void {
    const now = Date.now();
    for (const [tok, rec] of this.tokens) {
      if (now > rec.expiresAt) this.tokens.delete(tok);
    }
  }
}
