/**
 * ADVERSARIAL end-to-end proof for the server (bun:test).
 *
 * The server is spawned as a SUBPROCESS (`bun run src/index.ts`, PORT env on a
 * free port) and driven over real WebSockets with Bun's global WebSocket. The
 * subprocess approach is deliberate: GameLoop / RoomManager / PairingService
 * all hold `setInterval` handles, so importing the server in-process would keep
 * the test runner alive forever.
 *
 * What this proves:
 *   1. `welcome` carries a fresh resumeToken on createRoom / joinRoom / hello.
 *   2. A pairing token is single-use: a SECOND phone presenting the same
 *      (already consumed) token — or a garbage token — is rejected with
 *      `bad_token`, and the original phone keeps driving its player.
 *   3. An `input` frame arriving on a LAPTOP socket (or from an unbound
 *      socket) is ignored — input only ever moves the player it came from.
 *   4. A dropped laptop keeps its slot (connected=false in the lobby) and can
 *      resume with its stored token; the token ROTATES and the old one dies.
 *   5. Health/ammo change only through server decisions: ammo drains at the
 *      weapon's server cadence, not once per input message.
 *   6. Hitscan + damage + kills/deaths + `results` + host-only `rematch`.
 *   7. The validation gate: bad_json / bad_message.
 *   8. (second suite) the laptop grace window really sweeps the player.
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { createServer } from 'node:net';
import { join } from 'node:path';

/** Loose message shape — the harness only ever reads, never writes, frames. */
type AnyMsg = Record<string, any>;

/* ------------------------------- harness --------------------------------- */

const SERVER_DIR = join(import.meta.dir, '..', '..');

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => resolve(port));
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

interface ServerHandle {
  port: number;
  stop(): Promise<void>;
}

async function startServer(env: Record<string, string> = {}): Promise<ServerHandle> {
  const port = await freePort();
  const proc = Bun.spawn({
    cmd: ['bun', 'run', 'src/index.ts'],
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(port), ...env },
    stdout: 'ignore',
    stderr: 'pipe',
  });

  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) {
      const err = await new Response(proc.stderr).text();
      proc.kill();
      throw new Error(`server did not boot on :${port}\n${err}`);
    }
    await sleep(120);
  }

  return {
    port,
    async stop() {
      proc.kill();
      await proc.exited;
    },
  };
}

class TestClient {
  readonly inbox: AnyMsg[] = [];
  /** Sequential read cursor: `wait` never hands back a message twice. */
  private cursor = 0;
  private readonly waiters: Array<{
    pred: (m: AnyMsg) => boolean;
    resolve: (m: AnyMsg) => void;
  }> = [];
  private ws!: WebSocket;

  constructor(
    private readonly url: string,
    private readonly headers?: Record<string, string>,
  ) {}

  /** Open the socket and wait until it is usable. */
  async connect(timeoutMs = 10_000): Promise<this> {
    // Bun's DOM types do not advertise the `headers` option, but the runtime
    // accepts it — needed to prove the QR URL is built from the Origin header.
    const Ctor = WebSocket as unknown as new (
      url: string,
      opts?: { headers?: Record<string, string> },
    ) => WebSocket;
    this.ws = new Ctor(this.url, this.headers ? { headers: this.headers } : undefined);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ws open timeout')), timeoutMs);
      this.ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      this.ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('ws error'));
      });
      this.ws.addEventListener('close', () => {
        clearTimeout(timer);
        reject(new Error('ws closed before open'));
      });
    });
    this.ws.addEventListener('message', (ev) => this.onMessage(ev));
    return this;
  }

  send(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }

  /** Send a raw (possibly non-JSON) frame — for the bad_json path. */
  sendRaw(text: string): void {
    this.ws.send(text);
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      /* already closed */
    }
  }

  /** Next matching message after the read cursor (consumed exactly once). */
  async wait<T = AnyMsg>(pred: (m: AnyMsg) => boolean, timeoutMs = 8000): Promise<T> {
    for (let i = this.cursor; i < this.inbox.length; i++) {
      const msg = this.inbox[i]!;
      if (pred(msg)) {
        this.cursor = i + 1;
        return msg as T;
      }
    }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = this.waiters.findIndex((w) => w.resolve === done);
        if (i >= 0) this.waiters.splice(i, 1);
        reject(
          new Error(
            `timeout after ${timeoutMs}ms waiting for: ${String(pred)} ` +
              `(inbox: ${this.inbox.slice(-12).map((m) => m.t).join(',')})`,
          ),
        );
      }, timeoutMs);
      const done = (m: AnyMsg) => {
        clearTimeout(timer);
        // Consume every message up to and including the match.
        const idx = this.inbox.lastIndexOf(m);
        this.cursor = Math.max(this.cursor, idx + 1);
        resolve(m as T);
      };
      this.waiters.push({ pred, resolve: done });
    });
  }

  count(t: string): number {
    return this.inbox.filter((m) => m.t === t).length;
  }

  /** Most recent message of a type, or undefined. */
  last<T = AnyMsg>(t: string): T | undefined {
    for (let i = this.inbox.length - 1; i >= 0; i--) {
      if (this.inbox[i]!.t === t) return this.inbox[i] as T;
    }
    return undefined;
  }

  private onMessage(ev: MessageEvent): void {
    let msg: AnyMsg;
    try {
      msg = JSON.parse(String(ev.data)) as AnyMsg;
    } catch {
      return;
    }
    this.inbox.push(msg);
    for (const w of [...this.waiters]) {
      if (w.pred(msg)) {
        const i = this.waiters.indexOf(w);
        if (i >= 0) this.waiters.splice(i, 1);
        w.resolve(msg);
      }
    }
  }
}

async function connect(
  base: string,
  headers?: Record<string, string>,
): Promise<TestClient> {
  const c = new TestClient(`${base}/ws`, headers);
  return c.connect();
}

/** One controller input sample with sane defaults. */
function input(
  seq: number,
  patch: {
    move?: { x: number; y: number };
    look?: { dx: number; dy: number };
    held?: { fire?: boolean; sprint?: boolean };
    edges?: string[];
  } = {},
): AnyMsg {
  return {
    t: 'input',
    input: {
      seq,
      ts: Date.now(),
      move: patch.move ?? { x: 0, y: 0 },
      look: patch.look ?? { dx: 0, dy: 0 },
      held: { fire: patch.held?.fire ?? false, sprint: patch.held?.sprint ?? false },
      edges: patch.edges ?? [],
    },
  };
}

const me = (lobby: AnyMsg, playerId: string) =>
  lobby.players.find((p: AnyMsg) => p.playerId === playerId);

/* --------------------- state shared across the main suite ------------------ */
let laptopA!: TestClient;
let laptopB!: TestClient;
let laptopC!: TestClient;
let phone1!: TestClient;
let phoneB!: TestClient;
let phoneC!: TestClient;
let roomCode = '';
let hostId = '';
let bPlayerId = '';
let victimId = '';

/* ------------------------------- main suite -------------------------------- */

describe('arena-shooter server e2e (subprocess)', () => {
  let server: ServerHandle;
  let base: string;

  // KILL_LIMIT=1 so the (deterministic) single kill ends the match and the
  // results + rematch paths can be exercised without waiting 180s.
  // LAPTOP_GRACE is raised so a slow machine cannot sweep a player mid-test.
  beforeAll(async () => {
    server = await startServer({
      KILL_LIMIT: '1',
      MATCH_DURATION: '180',
      LAPTOP_GRACE: '300',
      RESUME_TOKEN_TTL: '900',
    });
    base = `http://127.0.0.1:${server.port}`;
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  });

  test('1. pairing, QR origin, and a second phone cannot steal a player', async () => {
    laptopA = await connect(base, { origin: 'http://laptop-a.test:5173' });
    laptopA.send({ t: 'createRoom', name: 'Alpha' });
    const wA = await laptopA.wait((m) => m.t === 'welcome');
    expect(wA.role).toBe('laptop');
    // Every welcome carries a resume token.
    expect(typeof wA.resumeToken).toBe('string');
    expect(wA.resumeToken.length).toBeGreaterThanOrEqual(16);
    roomCode = wA.roomCode;
    hostId = wA.playerId;

    laptopB = await connect(base, { origin: 'http://laptop-b.test:5173' });
    laptopB.send({ t: 'joinRoom', roomCode, name: 'Bravo' });
    const wB = await laptopB.wait((m) => m.t === 'welcome');
    expect(wB.playerId).not.toBe(wA.playerId);
    expect(typeof wB.resumeToken).toBe('string');
    expect(wB.resumeToken.length).toBeGreaterThanOrEqual(16);
    bPlayerId = wB.playerId;

    laptopC = await connect(base, { origin: 'http://laptop-c.test:5173' });
    laptopC.send({ t: 'joinRoom', roomCode, name: 'Ceta' });
    const wC = await laptopC.wait((m) => m.t === 'welcome');
    expect(wC.playerId).not.toBe(wA.playerId);
    expect(wC.playerId).not.toBe(wB.playerId);
    victimId = wC.playerId; // spawned at (0,0,-15) — straight down the -z axis

    /* --- pairing: the QR URL is built from the REQUESTING laptop's Origin --- */
    laptopA.send({ t: 'requestPairing' });
    const pt = await laptopA.wait((m) => m.t === 'pairingToken');
    expect(pt.token.length).toBeGreaterThanOrEqual(16);
    expect(pt.expiresIn).toBeGreaterThan(0);
    expect(pt.controllerUrl).toBe(
      `http://laptop-a.test:5173/controller.html?token=${encodeURIComponent(pt.token)}`,
    );
    // Room code and pairing token are different things.
    expect(pt.token).not.toBe(roomCode);

    /* --- phone P1 pairs --- */
    phone1 = await connect(base);
    phone1.send({ t: 'hello', role: 'controller', token: pt.token });
    const wc = await phone1.wait((m) => m.t === 'welcome');
    expect(wc.role).toBe('controller');
    expect(wc.playerId).toBe(wA.playerId); // the SERVER decided the binding
    expect(typeof wc.resumeToken).toBe('string');
    const bound = await laptopA.wait((m) => m.t === 'controllerBound');
    expect(bound.playerId).toBe(wA.playerId);
    const lobby = await laptopA.wait(
      (m) => m.t === 'lobby' && me(m.lobby, wA.playerId)?.controllerPaired === true,
    );
    expect(me(lobby.lobby, wA.playerId).connected).toBe(true);

    /* --- laptops B and C pair their own phones too, so the room is fully
     *     paired and the (authoritative) unpaired-start gate of test 2 holds.
     *     Each pairing is an independent laptop→token→phone dance. --- */
    for (const [laptop, slot] of [
      [laptopB, 2],
      [laptopC, 3],
    ] as const) {
      laptop.send({ t: 'requestPairing' });
      const tok = await laptop.wait((m) => m.t === 'pairingToken');
      const ph = await connect(base);
      ph.send({ t: 'hello', role: 'controller', token: tok.token });
      const welcome = await ph.wait((m) => m.t === 'welcome');
      expect(welcome.role).toBe('controller');
      expect(typeof welcome.resumeToken).toBe('string');
      await laptop.wait((m) => m.t === 'controllerBound');
      if (slot === 2) phoneB = ph;
      else phoneC = ph;
    }
    const fullLobby = await laptopA.wait((m) =>
      m.t === 'lobby' &&
      m.lobby.players.every((p: AnyMsg) => p.controllerPaired === true),
    );
    expect(fullLobby.lobby.players.length).toBe(3);

    /* --- ADVERSARIAL: phone P2 with the SAME (consumed) token --- */
    const phone2 = await connect(base);
    phone2.send({ t: 'hello', role: 'controller', token: pt.token });
    const e1 = await phone2.wait((m) => m.t === 'error');
    expect(e1.code).toBe('bad_token');

    /* --- ADVERSARIAL: phone P2 with a garbage token --- */
    phone2.send({ t: 'hello', role: 'controller', token: 'garbage-garbage-garbage-0000' });
    const e2 = await phone2.wait((m) => m.t === 'error');
    expect(e2.code).toBe('bad_token');

    /* --- ADVERSARIAL: token too short for the wire contract --- */
    phone2.send({ t: 'hello', role: 'controller', token: 'short' });
    const e3 = await phone2.wait((m) => m.t === 'error');
    expect(e3.code).toBe('bad_message');

    // P2 was never bound, so it must not be able to drive anyone…
    phone2.send(input(1, { move: { x: 1, y: 1 }, look: { dx: 0.9, dy: 0.9 } }));
    await sleep(250);

    // …and player A's auth state is untouched: no second phone, no extra
    // player in the room, P1 is still the bound controller.
    expect(phone2.count('welcome')).toBe(0);
    const afterLobby = laptopA.last<AnyMsg>('lobby')!;
    expect(afterLobby.lobby.players.length).toBe(3);
    const stillPaired = me(afterLobby.lobby, wA.playerId);
    expect(stillPaired.controllerPaired).toBe(true);
    expect(stillPaired.name).toBe('Alpha');
    expect(stillPaired.host).toBe(true);
  }, 30_000);

  test('2. only the controller socket moves the player', async () => {
    laptopA.send({ t: 'startMatch' });
    const cd = await laptopA.wait((m) => m.t === 'countdown');
    expect(cd.n).toBeGreaterThan(0);
    await laptopA.wait((m) => m.t === 'lobby' && m.lobby.phase === 'live', 15_000);

    // Auth state at spawn: (0,0,15) facing -z, full health + magazine.
    const ack0 = await laptopA.wait((m) => m.t === 'ack');
    expect(ack0.authState.health).toBe(100);
    expect(ack0.authState.ammo).toBe(30);
    expect(ack0.authState.weapon).toBe('pepper');
    expect(ack0.authState.pos.z).toBeCloseTo(15, 1);
    expect(ack0.authState.yaw).toBeCloseTo(0, 3);

    // The phone drives the player: look + forward move, applied server-side.
    phone1.send(input(1, { move: { x: 0, y: 1 }, look: { dx: 0.4, dy: 0 } }));
    const moved = await laptopA.wait(
      (m) => m.t === 'ack' && Math.abs(m.authState.yaw + 0.4) < 0.01,
      6000,
    );
    expect(moved.authState.seq).toBe(1); // last applied input seq
    // Forward is -z. The exact travel depends on how many ticks the input landed
// in before the ack, so bound it loosely-but-meaningfully (spawn is z=15) —
// a tight bound here flakes on slow machines, not on physics.
expect(moved.authState.pos.z).toBeLessThan(14.95); // forward is -z
expect(moved.authState.pos.z).toBeGreaterThan(13.5); // and actually moved

    // Both laptops receive the world snapshot.
    const snap = await laptopB.wait((m) => m.t === 'snapshot');
    expect(snap.snapshot.entities.length).toBe(3);
    const entity = snap.snapshot.entities.find((e: AnyMsg) => e.id === hostId);
    expect(entity.health).toBe(100);
    expect(entity.weapon).toBe('pepper');

    // Stop moving so the following assertions are stable.
    phone1.send(input(2, { move: { x: 0, y: 0 } }));
    await laptopA.wait((m) => m.t === 'ack' && m.authState.seq >= 2, 6000);
    await sleep(200);
    const stopped = laptopA.last<AnyMsg>('ack')!;
    expect(stopped.authState.pos.z).toBeLessThan(15);
    const stoppedPos = { ...stopped.authState.pos };

    /* --- ADVERSARIAL: an input message on a LAPTOP socket is ignored --- */
    laptopB.send(
      input(1, {
        move: { x: 0, y: 1 },
        look: { dx: 0.5, dy: 0.2 },
        held: { fire: true, sprint: true },
        edges: ['jump', 'switchWeapon'],
      }),
    );
    await sleep(400);
    const afterInjection = laptopA.last<AnyMsg>('ack')!;
    // B's look/move/fire/jump/switch never reached player A.
    expect(afterInjection.authState.yaw).toBeCloseTo(-0.4, 3);
    expect(afterInjection.authState.pitch).toBeCloseTo(0, 3);
    expect(afterInjection.authState.pos.z).toBeCloseTo(stoppedPos.z, 1);
    expect(afterInjection.authState.pos.y).toBeCloseTo(0, 3); // no phantom jump
    expect(afterInjection.authState.ammo).toBe(30); // no phantom shots
    expect(afterInjection.authState.weapon).toBe('pepper');
    expect(afterInjection.authState.seq).toBe(2);
  }, 30_000);

  test('3. ammo drains on the server cadence, not per input message', async () => {
    // Aim straight down -z (the axis the victim spawns on) and make sure the
    // trigger is released first.
    const cur = laptopA.last<AnyMsg>('ack')!;
    phone1.send(input(3, { look: { dx: cur.authState.yaw, dy: cur.authState.pitch } }));
    await laptopA.wait(
      (m) =>
        m.t === 'ack' && Math.abs(m.authState.yaw) < 0.02 && Math.abs(m.authState.pitch) < 0.02,
      6000,
    );
    phone1.send(input(4, { held: { fire: false } }));
    await sleep(250);

    const before = laptopA.last<AnyMsg>('ack')!.authState.ammo;
    expect(before).toBe(30);

    // 20 fire inputs in a tight burst: if the server trusted the message rate
    // the magazine would drop by ~20.
    for (let i = 0; i < 20; i++) phone1.send(input(100 + i, { held: { fire: true } }));
    await sleep(150);
    phone1.send(input(200, { held: { fire: false } }));
    await sleep(300);

    const after = laptopA.last<AnyMsg>('ack')!.authState.ammo;
    expect(after).toBeLessThan(before); // shots did happen…
    expect(before - after).toBeLessThanOrEqual(3); // …at ~10/s, not 20 per burst
    expect(after).toBeGreaterThanOrEqual(27);
  }, 30_000);

  test('4. laptop drop: grace window, resume, and token rotation', async () => {
    const oldToken = laptopA.inbox.find((m) => m.t === 'welcome')!.resumeToken;

    laptopA.close();
    // The lobby shows the player as disconnected but STILL PRESENT.
    const off = await laptopB.wait(
      (m) =>
        m.t === 'lobby' &&
        me(m.lobby, hostId)?.connected === false &&
        m.lobby.players.some((p: AnyMsg) => p.playerId === hostId),
    );
    expect(off.lobby.players.length).toBe(3);
    await sleep(120);

    /* --- resume with the stored token --- */
    const laptopA2 = await connect(base, { origin: 'http://laptop-a.test:5173' });
    laptopA2.send({
      t: 'resume',
      role: 'laptop',
      playerId: hostId,
      roomCode,
      token: oldToken,
    });
    const wA2 = await laptopA2.wait((m) => m.t === 'welcome');
    expect(wA2.playerId).toBe(hostId);
    expect(wA2.role).toBe('laptop');
    expect(wA2.resumeToken).not.toBe(oldToken); // rotated
    const backOnline = await laptopA2.wait(
      (m) => m.t === 'lobby' && me(m.lobby, hostId)?.connected === true,
    );
    expect(backOnline.lobby.phase).toBe('live');
    laptopA = laptopA2;

    /* --- the OLD token is dead (single-flight rotation) --- */
    const stale = await connect(base);
    stale.send({
      t: 'resume',
      role: 'laptop',
      playerId: hostId,
      roomCode,
      token: oldToken,
    });
    const err = await stale.wait((m) => m.t === 'error');
    expect(err.code).toBe('resume_failed');

    /* --- a valid token presented for the WRONG player is refused --- */
    const thief = await connect(base);
    thief.send({
      t: 'resume',
      role: 'laptop',
      playerId: bPlayerId,
      roomCode,
      token: wA2.resumeToken,
    });
    const err2 = await thief.wait((m) => m.t === 'error');
    expect(err2.code).toBe('resume_failed');
    // The real owner was not disturbed by the attempt.
    const stillMine = laptopA.last<AnyMsg>('lobby')!;
    expect(me(stillMine.lobby, hostId).connected).toBe(true);
    expect(stillMine.lobby.players.length).toBe(3);

    /* --- the phone can drop and resume too, keeping its player --- */
    const ctrlToken = phone1.inbox.find((m) => m.t === 'welcome')!.resumeToken;
    phone1.close();
    await laptopB.wait(
      (m) => m.t === 'lobby' && me(m.lobby, hostId)?.controllerPaired === false,
    );
    await sleep(80);
    const phone1b = await connect(base);
    phone1b.send({
      t: 'resume',
      role: 'controller',
      playerId: hostId,
      roomCode,
      token: ctrlToken,
    });
    const wc2 = await phone1b.wait((m) => m.t === 'welcome');
    expect(wc2.playerId).toBe(hostId);
    expect(wc2.role).toBe('controller');
    expect(wc2.resumeToken).not.toBe(ctrlToken);
    await laptopB.wait(
      (m) => m.t === 'lobby' && me(m.lobby, hostId)?.controllerPaired === true,
    );
    phone1 = phone1b;
  }, 30_000);

  test('5. hitscan damage, death, results, and host-only rematch', async () => {
    // Hold fire down the -z axis: laptop C spawned at (0,0,-15) facing +z.
    phone1.send(input(300, { held: { fire: true } }));

    // Damage is applied server-side: the victim's own laptop sees its health
    // drop and a `hit` VFX flag.
    const hurt = await laptopC.wait(
      (m) =>
        m.t === 'snapshot' &&
        m.snapshot.entities.some(
          (e: AnyMsg) => e.id === victimId && e.health < 100 && e.flags?.hit === true,
        ),
      10_000,
    );
    const victim = hurt.snapshot.entities.find((e: AnyMsg) => e.id === victimId);
    expect(victim.health).toBeLessThan(100);
    expect(victim.health).toBeGreaterThan(0);

    // The kill ends the match (KILL_LIMIT=1) -> results to EVERY laptop.
    const results = await laptopA.wait((m) => m.t === 'results', 10_000);
    expect(results.scores.length).toBe(3);
    const killer = results.scores.find((s: AnyMsg) => s.playerId === hostId);
    const victimRow = results.scores.find((s: AnyMsg) => s.playerId === victimId);
    expect(killer.kills).toBe(1);
    expect(killer.deaths).toBe(0);
    expect(killer.score).toBe(100); // 1*100 - 0*25
    expect(victimRow.kills).toBe(0);
    expect(victimRow.deaths).toBe(1);
    expect(victimRow.score).toBe(0); // clamped at 0 (0*100 - 1*25 = -25)

    // Every laptop saw the same scoreboard, sorted by score.
    const resultsB = await laptopB.wait((m) => m.t === 'results');
    expect(resultsB.scores.length).toBe(3);
    const resultsC = await laptopC.wait((m) => m.t === 'results');
    expect(resultsC.scores.map((s: AnyMsg) => s.playerId).sort()).toEqual(
      results.scores.map((s: AnyMsg) => s.playerId).sort(),
    );
    const scores = results.scores.map((s: AnyMsg) => s.score);
    expect([...scores].sort((a: number, b: number) => b - a)).toEqual(scores);

    await laptopA.wait((m) => m.t === 'lobby' && m.lobby.phase === 'results');
    phone1.send(input(301, { held: { fire: false } }));

    /* --- rematch is host-only and results-only --- */
    laptopB.send({ t: 'rematch' });
    const notHost = await laptopB.wait((m) => m.t === 'error');
    expect(notHost.code).toBe('not_host');

    // startMatch is lobby-only, so it is refused from results too.
    laptopA.send({ t: 'startMatch' });
    expect((await laptopA.wait((m) => m.t === 'error')).code).toBe('not_host');

    laptopA.send({ t: 'rematch' });
    await laptopA.wait((m) => m.t === 'lobby' && m.lobby.phase === 'countdown');
    await laptopA.wait((m) => m.t === 'lobby' && m.lobby.phase === 'live', 15_000);

    // Everything is wiped: health, ammo, weapon.
    const ackC = await laptopC.wait((m) => m.t === 'ack');
    expect(ackC.authState.health).toBe(100);
    expect(ackC.authState.ammo).toBe(30);
    expect(ackC.authState.weapon).toBe('pepper');
    const ackA = await laptopA.wait((m) => m.t === 'ack');
    expect(ackA.authState.health).toBe(100);
    expect(ackA.authState.ammo).toBe(30);
    const lobbyAfter = laptopA.last<AnyMsg>('lobby')!;
    expect(lobbyAfter.lobby.phase).toBe('live');
    for (const p of lobbyAfter.lobby.players) {
      expect(p.ready).toBe(false);
    }
  }, 40_000);

  test('6. the validation gate rejects bad_json and bad_message', async () => {
    laptopA.sendRaw('{ this is not json');
    expect((await laptopA.wait((m) => m.t === 'error')).code).toBe('bad_json');

    laptopA.send({ t: 'createRoom' }); // missing name
    expect((await laptopA.wait((m) => m.t === 'error')).code).toBe('bad_message');

    laptopA.send({ t: 'definitely-not-a-message' });
    expect((await laptopA.wait((m) => m.t === 'error')).code).toBe('bad_message');

    laptopA.send({ t: 'joinRoom', roomCode, name: 'x'.repeat(21) });
    expect((await laptopA.wait((m) => m.t === 'error')).code).toBe('bad_message');

    laptopA.send({ t: 'input', input: { seq: 0 } });
    expect((await laptopA.wait((m) => m.t === 'error')).code).toBe('bad_message');

    // A well-formed ping is still answered, so the socket survived.
    laptopA.send({ t: 'ping', ts: 12345 });
    const pong = await laptopA.wait((m) => m.t === 'pong');
    expect(pong.ts).toBe(12345);
  }, 30_000);
});

/* --------------------------- laptop grace sweep ---------------------------- */

describe('laptop grace window sweep', () => {
  let server: ServerHandle;
  let base: string;

  beforeAll(async () => {
    server = await startServer({ LAPTOP_GRACE: '1' });
    base = `http://127.0.0.1:${server.port}`;
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  });

  test('a dropped laptop is swept after the grace window', async () => {
    const a = await connect(base);
    a.send({ t: 'createRoom', name: 'Solo' });
    const wA = await a.wait((m) => m.t === 'welcome');

    const b = await connect(base);
    b.send({ t: 'joinRoom', roomCode: wA.roomCode, name: 'Other' });
    await b.wait((m) => m.t === 'welcome');

    a.close();
    await sleep(1800); // LAPTOP_GRACE=1s

    // The player is gone from the room entirely.
    const last = b.last<AnyMsg>('lobby')!;
    expect(last.lobby.players.length).toBe(1);
    expect(last.lobby.players[0].playerId).not.toBe(wA.playerId);

    // …and every credential it held is dead.
    const retry = await connect(base);
    retry.send({
      t: 'resume',
      role: 'laptop',
      playerId: wA.playerId,
      roomCode: wA.roomCode,
      token: wA.resumeToken,
    });
    expect((await retry.wait((m) => m.t === 'error')).code).toBe('resume_failed');
  }, 30_000);
});

/* ------------------------- unpaired start gate ----------------------------- */

describe('unpaired start gate (ARCHITECTURE §6)', () => {
  let server: ServerHandle;
  let base: string;

  beforeAll(async () => {
    server = await startServer({ LAPTOP_GRACE: '300', RESUME_TOKEN_TTL: '900' });
    base = `http://127.0.0.1:${server.port}`;
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  });

  test('a match cannot start while a phone-expecting player is unpaired', async () => {
    const host = await connect(base);
    host.send({ t: 'createRoom', name: 'Host' });
    const wHost = await host.wait((m) => m.t === 'welcome');

    const guest = await connect(base);
    guest.send({ t: 'joinRoom', roomCode: wHost.roomCode, name: 'Guest' });
    const wGuest = await guest.wait((m) => m.t === 'welcome');

    // Only the host pairs a phone.
    host.send({ t: 'requestPairing' });
    const tok = await host.wait((m) => m.t === 'pairingToken');
    const ph = await connect(base);
    ph.send({ t: 'hello', role: 'controller', token: tok.token });
    await ph.wait((m) => m.t === 'welcome');

    // The guest has no phone, so the gate refuses.
    host.send({ t: 'startMatch' });
    const err = await host.wait((m) => m.t === 'error');
    expect(err.code).toBe('unpaired');
    expect(err.message).toContain('Guest');
    // …and nothing started.
    const stillLobby = host.last<AnyMsg>('lobby')!;
    expect(stillLobby.lobby.phase).toBe('lobby');

    // Once the guest pairs, the same call starts the match.
    guest.send({ t: 'requestPairing' });
    const tok2 = await guest.wait((m) => m.t === 'pairingToken');
    const ph2 = await connect(base);
    ph2.send({ t: 'hello', role: 'controller', token: tok2.token });
    await ph2.wait((m) => m.t === 'welcome');

    host.send({ t: 'startMatch' });
    const cd = await host.wait((m) => m.t === 'countdown');
    expect(cd.n).toBeGreaterThan(0);
    await host.wait((m) => m.t === 'lobby' && m.lobby.phase === 'live', 15_000);

    host.close();
    guest.close();
    ph.close();
    ph2.close();
  }, 40_000);
});