/**
 * Resume tokens — the re-bind credential described in PROTOCOL.md.
 *
 * Roles and rules:
 *  - MINTED on every `welcome` (createRoom, joinRoom, hello, resume).
 *  - ROTATING: issuing a new token for a (playerId, role) pair invalidates the
 *    previous one for that pair, so at most one live token per role exists.
 *  - SINGLE-FLIGHT: `consume` burns the token as soon as it is looked up,
 *    whether the result is a success or a failure (PROTOCOL.md: a retry must
 *    present the new token from the resulting welcome).
 *  - SHORT-LIVED: expired records are swept; a dead token is `resume_failed`.
 *
 * The token is only a lookup key: the server alone decides which playerId a
 * socket may bind to. Presenting a valid token for player X on a socket that
 * already drives player Y just fails — it never grants authority over X.
 */
import type { Role } from '@arena/shared';
import { makeResumeToken } from '../util/ids';

interface ResumeRecord {
  playerId: string;
  roomCode: string;
  role: Role;
  expiresAt: number;
}

export interface ResumeBinding {
  playerId: string;
  roomCode: string;
  role: Role;
}

export class ResumeTokenService {
  private readonly records = new Map<string, ResumeRecord>();

  constructor(private readonly ttlMs: number) {
    setInterval(() => this.sweep(), 15_000);
  }

  /** Mint a fresh token, invalidating any previous one for this (player, role). */
  issue(playerId: string, roomCode: string, role: Role): string {
    this.revoke(playerId, role);
    const token = makeResumeToken();
    this.records.set(token, {
      playerId,
      roomCode,
      role,
      expiresAt: Date.now() + this.ttlMs,
    });
    return token;
  }

  /**
   * Burn + validate a token. Returns the binding it authorises, or null.
   * A mismatch (wrong role / player / room) is a rejection, not a grant.
   */
  consume(
    token: string,
    role: Role,
    playerId: string,
    roomCode: string,
  ): ResumeBinding | null {
    const rec = this.records.get(token);
    if (!rec) return null;
    this.records.delete(token); // single-flight: burned on success AND failure
    if (Date.now() > rec.expiresAt) return null;
    if (rec.role !== role || rec.playerId !== playerId || rec.roomCode !== roomCode) {
      return null;
    }
    return { playerId: rec.playerId, roomCode: rec.roomCode, role: rec.role };
  }

  /** Invalidate every token for one (player, role) pair. */
  revoke(playerId: string, role: Role): void {
    for (const [tok, rec] of this.records) {
      if (rec.playerId === playerId && rec.role === role) this.records.delete(tok);
    }
  }

  /** Invalidate every token for a player (both roles) — used when swept. */
  revokeAll(playerId: string): void {
    for (const [tok, rec] of this.records) {
      if (rec.playerId === playerId) this.records.delete(tok);
    }
  }

  private sweep(): void {
    const now = Date.now();
    for (const [tok, rec] of this.records) {
      if (now > rec.expiresAt) this.records.delete(tok);
    }
  }
}