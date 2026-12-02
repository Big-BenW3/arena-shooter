/**
 * Practice harness around the REAL authoritative simulation.
 *
 * `Simulation`, `Player` and the arena/combat helpers are imported from the
 * server over a relative path (Vite bundles them fine — the only non-browser
 * thing they touch, `process.env`, is shimmed in ./browserEnv), so movement,
 * collision, gravity, jump, look handling, weapon cycling, reload timing,
 * ammo, fire cadence and match lifecycle are EXACTLY the match code.
 *
 * What practice still owns, because the drill needs it and the match does not:
 *  - a fake `Room` (phase 'live', one player, no sockets) for the simulation to
 *    walk;
 *  - target boards + the hitscan against them + scoring (the server's raycast
 *    only knows players and arena solids);
 *  - the fixed-step driver + the phone/keyboard input seam (./input.ts).
 *
 * A round only "happens" when the simulation decrements ammo, so the drill
 * cannot out-shoot the real game.
 */
import type { AuthState, LobbyState, MatchPhase, WeaponId } from '@arena/shared';
import type { Room } from '../../../server/src/rooms/Room';
import { Player } from '../../../server/src/rooms/Player';
import { Simulation } from '../../../server/src/game/Simulation';
import { rematch as serverRematch } from '../../../server/src/game/match';
import { ARENA_RAY_BOXES, EYE_HEIGHT, rayAABB } from '../../../server/src/game/arena';
import { dirFromYawPitch } from '../../../server/src/game/combat';
import { WEAPONS } from '../../../server/src/game/weapons';
import type { InputSource } from './input';
import type { Target } from './targets';

const PLAYER_ID = 'p_practice';

/** The slice of `Room` the simulation actually touches. */
class PracticeRoom {
  readonly code = 'PRACTICE';
  readonly maxPlayers = 1;
  hostId: string | null = null;
  phase: MatchPhase = 'live';
  readonly players = new Map<string, Player>();
  readonly sim: Simulation;
  emptySince: number | null = null;
  /** Round-robin spawn cursor, shared with the server's spawn/respawn logic. */
  spawnCursor = 0;

  constructor() {
    this.sim = new Simulation(this as unknown as Room);
  }

  /** Present the fake room to server helpers that expect the real `Room`.
   *  The socket/grace members the server Room has are offline-only concerns. */
  asServerRoom(): Room {
    return this as unknown as Room;
  }

  get full(): boolean {
    return this.players.size >= this.maxPlayers;
  }

  addPlayer(p: Player): void {
    if (this.players.size === 0) {
      this.hostId = p.id;
      p.host = true;
    }
    p.placeAtSpawn(this.spawnCursor++);
    this.players.set(p.id, p);
    p.laptop = null;
    p.controller = null;
  }

  removePlayer(id: string): void {
    this.players.delete(id);
    if (this.hostId === id) this.hostId = null;
  }

  toLobbyState(): LobbyState {
    return {
      roomCode: this.code,
      hostId: this.hostId ?? '',
      maxPlayers: this.maxPlayers,
      players: [...this.players.values()].map((p) => p.toStatus()),
      phase: this.phase,
      mode: 'practice',
    };
  }

  /** No sockets in practice — the simulation only calls these defensively. */
  broadcastLobby(): void { /* offline */ }
  broadcastLaptops(msg: unknown): void { void msg; }
}

export interface PracticeEvents {
  onShot?: () => void;
  onHit?: (points: number) => void;
}

export class PracticeSim {
  readonly room = new PracticeRoom();
  readonly player: Player;
  private prevAmmo = -1;
  private accumulator = 0;
  /** Simulation tick, in seconds (RATES.TICK). */
  private readonly tickDt = 1 / 30;

  score = 0;
  shots = 0;
  hits = 0;

  constructor(
    private readonly source: InputSource,
    private readonly targets: readonly Target[],
    private readonly events: PracticeEvents = {},
  ) {
    const player = new Player(PLAYER_ID, 'You', 'pip');
    this.room.addPlayer(player);
    this.player = player;
    this.prevAmmo = this.player.auth.ammo;
  }

  /** Authoritative state, mirrored onto the camera/HUD. */
  get auth(): AuthState {
    return this.player.auth;
  }

  /** Ammo in the current magazine (server-owned). */
  ammo(): number {
    return this.player.auth.ammo;
  }

  get weapon(): WeaponId {
    return this.player.auth.weapon;
  }

  /** True while the reload timer runs. */
  get reloading(): boolean {
    return this.player.reloadUntil > Date.now();
  }

  /** True once the drill is over (the server's match clock or kill limit). During
   *  the post-drill countdown the phase is 'countdown' — not finished, not live. */
  get finished(): boolean {
    return this.room.phase === 'results';
  }

  /** The server's own rematch: reset scoreboard + 5..1 countdown + live again.
   *  The drill's own counters go with it. */
  restart(): void {
    serverRematch(this.room.asServerRoom());
    this.score = 0;
    this.hits = 0;
    this.shots = 0;
    this.accumulator = 0;
    this.prevAmmo = this.player.auth.ammo;
    for (const t of this.targets) { t.flash = 0; t.hits = 0; }
  }

  /** Advance the world by a real-time delta (fixed-step inside). */
  update(dt: number): void {
    if (this.finished) return;
    this.accumulator += dt;
    const maxTicks = 5; // never simulate more than a few ticks behind
    let ticks = 0;
    while (this.accumulator >= this.tickDt && ticks < maxTicks) {
      this.accumulator -= this.tickDt;
      ticks++;
      this.tick(this.tickDt);
    }
    if (ticks === maxTicks) this.accumulator = 0;
  }

  /** One authoritative tick. */
  private tick(dt: number): void {
    this.player.input = this.source.sample(Date.now());
    this.room.sim.step(dt);

    // A shot only exists if the server took ammo for it: cadence, reload state
    // and the magazine are all its decision.
    if (this.player.auth.ammo < this.prevAmmo) {
      this.shots++;
      this.events.onShot?.();
      this.resolveShot();
    }
    this.prevAmmo = this.player.auth.ammo;
  }

  /** Hitscan against the drill boards, occluded by the arena solids. */
  private resolveShot(): void {
    const auth = this.player.auth;
    const dir = dirFromYawPitch(auth.yaw, auth.pitch);
    const origin = {
      x: auth.pos.x,
      y: auth.pos.y + EYE_HEIGHT,
      z: auth.pos.z,
    };

    // Nearest board, then the nearest arena solid: a wall in front of the board
    // eats the shot (exactly how the server resolves its own rays). The range is
    // the weapon's, so the longshot reaches and the boomer does not.
    const range = WEAPONS[auth.weapon].range;
    let best: { target: Target; t: number } | null = null;
    for (const target of this.targets) {
      const t = rayAABB(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, target.box, range);
      if (t < 0) continue;
      if (!best || t < best.t) best = { target, t };
    }
    if (!best) return;

    for (const bx of ARENA_RAY_BOXES) {
      const t = rayAABB(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, bx, best.t);
      if (t >= 0 && t <= best.t) return;
    }

    best.target.flash = 1;
    best.target.hits++;
    this.hits++;
    this.score += best.target.points;
    this.events.onHit?.(best.target.points);
  }
}