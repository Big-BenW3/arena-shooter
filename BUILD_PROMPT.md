# MASTER BUILD PROMPT — Arena Shooter

> Feed this file to the orchestrating agent. It defines the agent roster (max 5),
> each agent's mission and owned files, the orchestration/phase gates, the
> contracts they hand each other, and the detail checklist every agent must
> honor. Read `ARCHITECTURE.md` first — it is the source of truth; this file is
> *how to build it*. Do not contradict the brief or ARCHITECTURE; if something is
> ambiguous or an "open decision", surface it, propose a labeled default, and
> keep going — never silently invent a product decision.

---

## 0. Orchestrator role

You are the **Orchestrator**. You do not write feature code yourself. You:

1. **Freeze the contract first.** Run Agent 1 to completion and lock `packages/shared` before anything else starts. Everything depends on it.
2. **Spawn at most 5 sub-agents** (listed below). Never exceed 5 concurrent. Run Phase B's three agents in parallel; gate each phase.
3. **Guard the shared contract.** Only Agent 1 (or you, on its behalf) may edit `packages/shared`. Any other agent needing a protocol change files a *contract-change request* to you; you apply it in `shared`, bump `PROTOCOL_VERSION`, and notify the others. No agent edits the wire types locally.
4. **Enforce the Definition of Done** (§5) and the Detail Checklist (§6) at every gate. Reject work that fails a gate; send it back with the specific failing item.
5. **Integrate and verify.** Phase C (Agent 5) only starts when B's three agents pass their gates.
6. **Keep a running status** (what's done, in-flight, blocked) and report it after each phase.

**Branching:** one branch per agent (`feat/shared`, `feat/server`, `feat/controller`, `feat/client`, `feat/integration`). Small, reviewable commits. Agent 5 merges to `main` only after integration passes. Commit messages: `area: what changed` (e.g. `server: single-use pairing tokens`).

**Golden rule:** the server is authoritative; clients predict/interpolate but never dictate truth. If any task would let a client assert position, hits, damage, ammo or match outcome, stop and redesign.

---

## 1. Agent roster (MAX 5)

| # | Agent | Owns (paths) | Depends on | Runs in |
|---|---|---|---|---|
| 1 | **Protocol & Shared Core** | `packages/shared/**`, `tsconfig.base.json` | — | Phase A (first, blocking) |
| 2 | **Backend / Server (Render)** | `server/**` | 1 | Phase B (parallel) |
| 3 | **Phone Controller** | `web/src/controller/**`, `web/controller.html` | 1 | Phase B (parallel) |
| 4 | **Render Client + Lobby (Vercel)** | `web/src/{game,lobby,net,practice}/**`, `web/src/landing.ts`, `web/*.html` (except controller) | 1 | Phase B (parallel) |
| 5 | **Integration, Netcode & Deploy** | cross-cutting: reconnect/resume, Rapier collision + hitscan, CI, `vercel.json`, `server/Dockerfile`+`render.yaml`, latency harness | 2,3,4 | Phase C (last) |

> These 5 are the ceiling. Do not spawn a 6th. If a workload is too big for one
> agent, the Orchestrator sequences more tasks *within* that agent, it does not
> add agents.

---

## 2. Agent specs

### Agent 1 — Protocol & Shared Core  *(Phase A, blocks everyone)*
**Mission:** make `@arena/shared` the single, frozen wire contract so the other three can build against a stable surface.
**Tasks**
- Finalize `protocol.ts` (every client→server and server→client message), `input.ts`, `snapshot.ts`, `rooms.ts`, `constants.ts`.
- Add a tiny runtime validator for inbound messages (shape + bounds) usable by both server and clients; reject malformed input without throwing.
- Add a `resume` handshake message pair (client presents a short-lived reconnect token + playerId; server re-binds or rejects) — this unblocks the lobby→game navigation that Agents 4 & 5 need.
- Document each field inline. Bump `PROTOCOL_VERSION` on any change.
**Deliverables / handoff:** compiles clean under `tsc`; a one-page `PROTOCOL.md` note (message table + examples) for the other agents.
**DoD:** `bun run typecheck` passes; no `any` on the wire; every message has a `t` discriminator; validator unit-tested.

### Agent 2 — Backend / Server (Render)
**Mission:** the authoritative Bun service: rooms, pairing, fixed-tick simulation, snapshots.
**Tasks**
- Flesh out `rooms/`, `pairing/`, `ws/`, `game/`, `http/health.ts`, `index.ts`.
- **Pairing security (critical):** tokens are single-use, short-lived, hard-to-guess, revocable; room code ≠ token; the server alone maps token→playerId; a phone can never select/override a playerId via client data; re-pair must not bind to the wrong player.
- Fixed-timestep loop at `RATES.TICK`; snapshots at `RATES.SNAPSHOT`; per-player `ack` for reconciliation.
- Authoritative movement, collision clamp, firing cadence, ammo, reload, hit detection, health/damage, respawn, match phase (`lobby→countdown→live→results→rematch`).
- Input handling: accept only from the player's own controller socket; drop stale/out-of-order `seq`; coalesce look; apply one-shot edges exactly once.
- Disconnect/reconnect: on laptop drop, grace period + resume (coordinate with Agent 1's resume handshake); on controller drop, allow clean re-pair; on process restart, clients get `sessionEnded`.
- CORS/Origin validation from `ALLOWED_ORIGINS`; `/health` cheap + side-effect free.
**DoD:** two simulated clients can create/join, pair, exchange input→snapshot; a second phone cannot drive another player's character (prove with a test); tick loop stable under a modest player count.

### Agent 3 — Phone Controller
**Mission:** a precise, multi-touch landscape controller that feels like a mobile shooter.
**Tasks**
- `pointer.ts` multi-touch routing (independent pointer ids), `Joystick.ts` (movement only, dead zone), `LookArea.ts` (right free-look drag — **never** a second joystick; separate H/V sensitivity), `Buttons.ts` (shoot/jump/reload/sprint/switch + optional ability), `InputSender.ts` (fixed-rate, coalesced, monotonic seq), `main.ts` (pairing via QR token, HUD).
- Browser hygiene: `touch-action:none`, block scroll/pull-to-refresh/pinch-zoom/text-select; handle `pointerup`/`pointercancel`/visibility/blur so no button or movement sticks; portrait → rotate prompt.
- Simultaneous move + look + button must all work at once.
- Connection states surfaced: connecting/paired/reconnecting/disconnected.
**DoD:** on a real phone, three-finger move+look+fire works; losing focus mid-press releases cleanly; reconnect re-binds to the same player; input rate respects `RATES.INPUT_MAX` and never backlogs.

### Agent 4 — Render Client + Lobby (Vercel)
**Mission:** the laptop first-person view + the lobby/landing/practice pages.
**Tasks**
- `game/`: Three.js renderer, `FirstPersonCamera` (+ view-model layer with its own FOV so the gun never clips walls), `RemotePlayers` (interpolate between the two latest snapshots, ~100 ms buffer), `LocalPlayer` (reconcile to `ack`, smooth, no visible snapping), `NetClient` (+ Agent 1's resume handshake on first open).
- `lobby/` + `landing.ts`: create/join, display names, QR pairing render, readiness, host start, countdown → route to game; show not-ready/unpaired players to the host.
- `practice/`: reuse real movement/aim/weapon systems against stationary + moving targets (bots if feasible); phone controller preferred, keyboard/mouse fallback for solo.
- Wire approved art hooks: one base character body + 4 cosmetic variants, weapon view-models, arena blockout slot (models land in Phase C/asset pass).
- Clear reconnect/`sessionEnded` UI, never a frozen screen.
**DoD:** lobby round-trips with the server; countdown loads the game; a second browser shows the other player interpolating smoothly; FP camera responds to the paired phone's look with no wall-clip on the view model.

### Agent 5 — Integration, Netcode & Deploy
**Mission:** make the three halves one game, tune the feel, and ship it to free tiers.
**Tasks**
- End-to-end wire-up across real devices/networks; finalize the lobby→game resume token flow with Agents 1/2/4.
- Replace physics TODOs: Rapier collision (arena + players) and server hitscan in `combat.ts`; respawn.
- Netcode tuning: interpolation buffer, snapshot/input rates, reconciliation smoothing — measure, don't guess. Build a small latency/jitter/packet-loss harness (phone→server RTT, server→laptop delay, input→visible response). Add an in-game connection indicator.
- Deploy: Vercel (static, `VITE_SERVER_URL` → wss Render URL) and one Bun Render service (`Dockerfile`+`render.yaml`, `/health`). Verify sleep/cold-start/restart behavior; optional UptimeRobot keep-warm against `/health`; confirm reconnect logic survives a restart.
- Minimal CI: typecheck + build both workspaces.
**DoD:** multiple players on separate laptops + phones over different networks play a full loop (lobby→countdown→match→results→rematch); a server restart shows a clean reconnect/ended message; latency numbers recorded against the brief's targets.

---

## 3. Orchestration plan (phases & gates)

```
PHASE A  ── Agent 1 (shared contract)  ───────────────┐  GATE A: typecheck + validator tests pass,
                                                       │          PROTOCOL.md published, resume msgs defined
                                                       ▼
PHASE B  ── Agent 2 ─┐                                     (3 agents IN PARALLEL, each on its own branch)
            Agent 3 ─┼── build against frozen shared ──┐  GATE B: each agent's DoD met; mock/stub the
            Agent 4 ─┘                                 │          other side where needed; no shared edits
                                                       ▼
PHASE C  ── Agent 5 (integrate + netcode + deploy) ───►   GATE C: end-to-end demo criteria (§4) pass
```

- **Gate A is hard:** Phase B cannot start until shared is frozen. A late contract change = Orchestrator applies it in shared, bumps version, re-notifies B.
- **Phase B parallelism:** Agents 2/3/4 must not block on each other. Each stubs the counterpart (e.g. controller tests against a fake socket; client tests against a recorded snapshot stream) until Phase C.
- **Gate C:** only green when the global acceptance criteria below pass on real devices.

---

## 4. Global acceptance / demo criteria (Gate C)

1. Two+ players, each own laptop + own phone, on **different networks**, complete lobby → QR pair → countdown → match → results → rematch with no accounts.
2. Each phone controls **only** its own player (verified adversarially).
3. Simultaneous move + look + shoot on the phone; no stuck inputs after focus loss.
4. Remote players interpolate smoothly; local player reconciles without visible snapping.
5. Server is authoritative for position/hits/damage/ammo/match; a tampered client cannot cheat these.
6. Server restart / disconnect → clean reconnect-or-ended UI, never frozen.
7. Latency numbers recorded vs targets (60 FPS render, 30 Hz tick, 20–30 Hz snapshots, 30–60 Hz input).
8. Deployed: frontend on Vercel, one Bun service on Render Free, `/health` green.

---

## 5. Definition of Done (every agent)
- `bun run typecheck` clean; no new `any` on shared/wire surfaces.
- Only the agent's owned paths changed (plus contract requests routed through the Orchestrator).
- The agent's own DoD bullets (§2) demonstrably met, with a short note on how verified.
- No secrets committed; `.env` stays untracked; `.env.example` updated if a var was added.
- Handles the sad paths it owns (bad token, dropped socket, portrait, room full, stale input).

---

## 6. Detail checklist — "pay attention to detail" (reject work that misses these)

**Netcode / authority**
- [ ] Server authoritative for position, collision, firing, ammo, hits, damage, results.
- [ ] Inputs carry monotonic `seq`; stale/out-of-order dropped; one-shots applied exactly once; held vs one-shot never confused.
- [ ] Look events coalesced; no unbounded input backlog.
- [ ] Remote interpolation + local reconciliation; no visible snapping.
- [ ] JSON v1; binary only if profiling proves need (don't pre-optimize).

**Pairing / identity**
- [ ] Room code ≠ pairing token. Token single-use, short-lived, hard-to-guess, revocable.
- [ ] Server decides token→player binding; client cannot choose/override playerId.
- [ ] Re-pair/reconnect never binds a phone to the wrong player.

**Controller**
- [ ] Left joystick = movement only; dead zone configurable.
- [ ] Right area = free-look drag, **not** a second joystick; separate H/V sensitivity; pitch clamped.
- [ ] Multi-touch: move + look + button simultaneously via independent pointer ids.
- [ ] `touch-action:none`; scroll/pull-to-refresh/pinch-zoom/text-select blocked.
- [ ] `pointerup`/`pointercancel`/visibility/blur release everything — no stuck buttons.
- [ ] Portrait → rotate prompt; safe-area/notch aware.

**Client / render**
- [ ] First-person; view-model on its own layer/FOV — gun never clips walls.
- [ ] Interpolation buffer tuned (~100 ms start); connection indicator present.

**Rooms / lifecycle / hosting**
- [ ] In-memory rooms; server restart → `sessionEnded`, clear reconnect UI, never frozen.
- [ ] No match starts for a phone-expecting player until paired (or explicit alternate input).
- [ ] Open decisions (max players, expiration, host-disconnect, host transfer) are *labeled defaults*, surfaced not silently chosen.
- [ ] Render Free realities respected: nothing durable on local disk; `/health` cheap; reconnect logic kept regardless of UptimeRobot.

**Hygiene**
- [ ] No accounts/DB/Redis/WebRTC in v1 unless asked.
- [ ] Deploy split intact: all `web/` → Vercel, all `server/` → Render; `shared` compiled into both.
- [ ] Verify current Render/UptimeRobot/Bun docs before relying on platform behavior.

---

## 7. How to run / verify (hand to every agent)
```bash
bun install
# backend (Render target)
cd server && bun run dev        # :8080  /health + /ws
# frontend (Vercel target)
cd web && bun run dev           # :5173  (host:true exposes LAN IP for phone)
# gates
bun run typecheck               # whole monorepo
cd web && bun run build         # static output for Vercel
```
Cross-device testing: expose the backend (LAN IP, tunnel, or deployed URL), set `web/.env` `VITE_SERVER_URL` accordingly, open the laptop client, create a room, scan the QR with a phone on a different network.

---

## 8. Reporting
After each gate, the Orchestrator reports: phase, which agents passed/failed (with the specific failing checklist item), any contract changes applied (and new `PROTOCOL_VERSION`), open decisions still pending a human, and the next phase's plan. Keep it short and factual.
