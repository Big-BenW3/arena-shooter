# Arena Shooter — System Architecture

> Browser-based, real-time 3D multiplayer arena shooter. Each player uses their **laptop** as their game view and their **phone** as a dedicated controller. No accounts, no downloads, no gamepads. First-person, toy-like art direction (see the Art Direction & Asset Reference doc).

This document is the technical source of truth for the implementation. It describes the three runtimes, how they connect, the netcode model, the message protocol, and exactly which files live where and deploy where.

---

## 1. Three runtimes, two deployments

There are **three distinct clients/processes**, deployed across **two platforms**.

```
                         RENDER  (authoritative backend)
                   ┌───────────────────────────────────────┐
                   │        Bun realtime server             │
                   │  HTTP (/health) + WebSocket            │
                   │  rooms · pairing · input · simulation  │
                   │  server-authoritative game state       │
                   └───────────────────────────────────────┘
                         ▲                 ▲            ▲
             WebSocket   │                 │            │  WebSocket
            (input up,   │                 │            │ (snapshots down,
         ack/snapshot    │                 │            │  input up)
             down)       │                 │            │
          ┌──────────────┴──┐     ┌────────┴───────┐  ┌─┴───────────────┐
          │ PHONE controller │     │ LAPTOP game    │  │  (more players) │
          │  (web page)      │     │  client (web)  │  │                 │
          │  pointer input   │     │  Three.js FP   │  │                 │
          └──────────────────┘     └────────────────┘  └─────────────────┘
                   └──────────── VERCEL (static frontend) ────────────┘
```

- **Vercel** serves *all* browser code as static assets: the landing page, lobby, laptop game client, phone controller page, and practice mode. Vercel is **not** a game server.
- **Render** runs *one* persistent Bun web service: HTTP + a single authoritative WebSocket server. This is where rooms, pairing, input processing, physics and match state live.
- The phone does **not** talk to the laptop directly. Both connect to Render over WebSockets. No WebRTC in v1.

### Why this split
A browser cannot run the authoritative loop (clients are untrusted and come/go). Vercel is great at static/CDN but cannot hold a long-lived stateful socket + tick loop. Render runs one always-on process that owns the truth. See `§8 Deployment`.

---

## 2. Repository layout (Bun workspaces monorepo)

```
arena-shooter/
├── package.json                  # root; Bun workspaces
├── tsconfig.base.json            # shared compiler options
├── .env.example                  # documented env vars
├── ARCHITECTURE.md               # this file
├── README.md                     # quickstart
│
├── packages/
│   └── shared/                   # @arena/shared — imported by BOTH server and web
│       └── src/
│           ├── constants.ts      # tick rates, limits, dead zones, timeouts
│           ├── protocol.ts       # every WS message type (the wire contract)
│           ├── input.ts          # controller input state + action enums
│           ├── snapshot.ts       # world snapshot / entity state types
│           ├── rooms.ts          # room / player / lobby DTOs
│           └── index.ts          # barrel export
│
├── server/                       # ===> DEPLOYS TO RENDER <===
│   ├── Dockerfile                # explicit Bun runtime for reproducible deploy
│   ├── render.yaml               # Render blueprint (one web service)
│   ├── .env.example
│   └── src/
│       ├── index.ts              # Bun.serve(): HTTP routes + WS upgrade + tick
│       ├── config.ts             # reads env (PORT, origins, tick rates)
│       ├── http/health.ts        # GET /health -> 200 (keep-warm + monitoring)
│       ├── ws/socket.ts          # upgrade, per-connection state, open/close
│       ├── ws/dispatch.ts        # parse + route inbound messages
│       ├── rooms/RoomManager.ts  # create/join/expire rooms; code generation
│       ├── rooms/Room.ts         # one room: players, host, lobby, match state
│       ├── rooms/Player.ts       # one player identity + its two connections
│       ├── pairing/PairingService.ts # issue/validate/consume pairing tokens
│       ├── game/GameLoop.ts      # fixed-timestep authoritative tick
│       ├── game/Simulation.ts    # apply inputs; movement/physics/match state
│       ├── game/combat.ts        # firing, hit detection, damage, ammo
│       ├── game/snapshot.ts      # build per-tick snapshots for laptop clients
│       └── util/ids.ts           # short room codes, secure tokens, player ids
│
└── web/                          # ===> DEPLOYS TO VERCEL <===
    ├── vercel.json               # multi-page static build config
    ├── vite.config.ts            # multi-entry bundler -> static /dist
    ├── index.html                # landing: Create / Join / Practice
    ├── lobby.html                # room lobby + QR pairing
    ├── game.html                 # LAPTOP first-person game client
    ├── controller.html           # PHONE controller (opened from QR)
    ├── practice.html             # practice mode
    └── src/
        ├── net/Connection.ts     # WS client wrapper: connect, reconnect, seq
        ├── lobby/main.ts         # lobby UI + readiness + start
        ├── lobby/qr.ts           # render pairing QR from token
        ├── game/main.ts          # bootstraps the laptop client
        ├── game/NetClient.ts     # laptop <-> server messages; snapshot intake
        ├── game/FirstPersonCamera.ts # FP camera + view model
        ├── game/RemotePlayers.ts # interpolate other players between snapshots
        ├── game/LocalPlayer.ts   # client-side prediction + reconciliation
        ├── controller/main.ts    # bootstraps the phone controller
        ├── controller/pointer.ts # multi-touch pointer tracking + touch-action
        ├── controller/Joystick.ts# fixed left movement joystick (dead zone)
        ├── controller/LookArea.ts# right free-look/aim drag surface
        ├── controller/Buttons.ts # shoot/jump/reload/sprint/switch/(ability)
        └── controller/InputSender.ts # coalesce + send input at a fixed rate
```

Everything in `web/` goes to Vercel. Everything in `server/` goes to Render. `packages/shared/` is compiled into both so the **wire protocol is defined exactly once**.

---

## 3. Connection & identity model

1. Laptop opens the site (Vercel) → **Create Room** or **Join Room** (room code) → picks a temporary display name.
2. Laptop opens a WebSocket to Render and is assigned a **temporary `playerId`** bound to that room.
3. In the lobby, the laptop requests **Connect Controller**. The server issues a short-lived, single-use **pairing token** for *that* player/session and the laptop shows it as a QR code (controller URL + token).
4. The phone scans the QR, opens `controller.html`, and sends the token over its own WebSocket.
5. The server validates the token and **binds the phone connection to that exact `playerId`**. The token is consumed (invalidated).
6. Both the laptop socket and the phone socket now map to the same `playerId` in the same room.

**Rules (from the brief):**
- Room code ≠ pairing token (separate values).
- The *server* decides which player a controller belongs to. A phone cannot pick an arbitrary `playerId` via client data.
- Tokens are short-lived, single-use, hard to guess, revocable.
- Reconnect/re-pair must never bind a phone to the wrong player.

See `pairing/PairingService.ts` and `rooms/Player.ts`.

---

## 4. Netcode model (server-authoritative)

```
 PHONE                         RENDER SERVER                      LAPTOP
   │  InputState (30–60/s) ───────▶ │                               │
   │                                │ apply input to player         │
   │                                │ fixed tick @30Hz:             │
   │                                │  movement · collisions        │
   │                                │  firing · hit · damage        │
   │                                │ build snapshot                │
   │                                │ ── Snapshot (20–30/s) ───────▶│ interpolate remotes
   │                                │ ── Ack(seq, authState) ──────▶│ reconcile local player
```

- **Authority:** the server owns position validation, collisions, firing, ammo, hit detection, health/damage and match results. Clients never report hits or authoritative positions.
- **Local responsiveness:** the laptop runs **client-side prediction** for its own movement + camera (`LocalPlayer.ts`) and reconciles against the server `Ack` using the input sequence number.
- **Remote players:** rendered via **interpolation** between the two most recent snapshots (`RemotePlayers.ts`) to stay smooth at 20–30 snapshots/s.
- **Inputs carry a monotonically increasing `seq`.** Held actions (move, auto-fire) are distinguished from one-shot actions (jump, reload, switch) so nothing is lost or repeated (`shared/input.ts`).
- **Coalescing:** high-frequency look deltas are merged before sending; no unbounded backlog of stale input (`InputSender.ts`).
- **Transport format:** JSON for v1 (simple, debuggable). Switch to binary only if profiling proves a need. Hook point is `Connection.ts` / `ws/dispatch.ts`.

### Target rates (tune after real-device testing)
| System | Initial target |
|---|---:|
| Laptop render | 60 FPS |
| Controller input | 30–60 updates/s while changing |
| Server simulation | 30 ticks/s |
| Snapshots to laptops | 20–30 updates/s |

---

## 5. Message protocol (the wire contract)

All messages are `{ t: <type>, ... }`. Defined in `packages/shared/src/protocol.ts`. Summary:

**Client → Server**
| `t` | From | Payload | Meaning |
|---|---|---|---|
| `hello` | laptop/phone | `role`, `roomCode?`, `name?`, `token?` | identify + join/attach |
| `createRoom` | laptop | `name` | make a room, become host |
| `joinRoom` | laptop | `roomCode`, `name` | join existing room |
| `requestPairing` | laptop | — | ask server for a pairing token (QR) |
| `ready` | laptop | `ready: bool` | lobby readiness |
| `startMatch` | host | — | begin countdown |
| `input` | phone | `seq`, `move`, `look`, `buttons` | controller input state |
| `ping` | any | `ts` | latency probe |

**Server → Client**
| `t` | To | Payload | Meaning |
|---|---|---|---|
| `welcome` | both | `playerId`, `roomCode`, `role` | assigned identity |
| `pairingToken` | laptop | `token`, `controllerUrl`, `expiresIn` | build the QR |
| `controllerBound` | laptop | `playerId` | phone paired OK |
| `lobby` | laptop | `LobbyState` | player list + statuses |
| `countdown` | both | `n` | 5..1 before match |
| `snapshot` | laptop | `tick`, `entities[]` | world state to render |
| `ack` | laptop | `seq`, `authState` | reconciliation for local player |
| `connState` | both | `state` | connecting/paired/reconnecting/disconnected |
| `sessionEnded` | both | `reason` | server restart / room gone (show reconnect UI) |
| `pong` | any | `ts` | latency reply |

---

## 6. Room & match lifecycle

`idle → lobby → countdown(5..1) → match → results → (rematch → lobby)`

- Rooms + player state are **in memory on one instance** (MVP). A server restart ends active rooms; clients must show a clear `sessionEnded` / reconnect message, never a frozen screen.
- Host can start the match; lobby shows who is connected / controller-paired / ready.
- No match begins for a player expected to use a phone until their controller is paired (or they explicitly choose an alternative input).
- **Open product decisions** (kept visible, not silently chosen): max players, room expiration, host-disconnect behavior, host transfer. Defaults proposed in `config.ts` and labeled as defaults.

---

## 7. Phone controller interaction (landscape)

- **Left:** fixed virtual joystick → movement only, configurable dead zone (`Joystick.ts`).
- **Right/main:** open free-look drag surface → camera + aim (NOT a second joystick) (`LookArea.ts`). Separate H/V sensitivity.
- **Buttons:** shoot, jump, reload, sprint, switch weapon, optional ability (`Buttons.ts`).
- **Multi-touch:** Pointer Events with independent pointer-id tracking so move + look + button fire simultaneously (`pointer.ts`).
- **Browser hygiene:** `touch-action: none` on the surface; prevent scroll, pull-to-refresh, pinch-zoom, text selection; handle `pointerup`/`pointercancel`/visibility/blur so buttons can't stick.
- Ask the user to rotate to landscape if portrait.

---

## 8. Deployment

### Vercel (frontend) — `web/`
Static multi-page build (`vite build` → `dist/`). `vercel.json` sets the build/output. All pages + 3D assets are CDN-served. Set the backend URL via build-time env (`VITE_SERVER_URL`).

### Render (backend) — `server/`
One **Bun Web Service** via `Dockerfile` (explicit runtime) described by `render.yaml`. Reads `PORT` from Render; validates allowed Origin(s) for CORS; exposes `GET /health`.

**Render Free realities (handle deliberately):** spins down after ~15 min idle (~1 min cold start); 750 instance-hours/month/workspace; ephemeral filesystem (store no durable room/session data on disk); may restart anytime; single instance. Incoming WebSocket messages from existing connections count as activity. Treat Free as a demo/MVP tier.

**Keep-warm (optional):** UptimeRobot HTTP check (5-min interval on Free) against `/health` can help avoid the idle spin-down, but it is best-effort, not an uptime guarantee, and continuous running consumes the monthly hours. Keep reconnect logic regardless.

---

## 9. Build order (recommended)

0. **Visual approval gate** — already handled (art direction doc). 
1. **Technical proof:** laptop connects to Bun WS; phone scans QR and binds as that player; move/look round-trips phone→server→laptop; verify one phone cannot control another player; measure latency across real networks.
2. **Core foundation:** rooms/lobby/ready/countdown; player identity + pairing lifecycle; movement/camera/physics/collision; server-authoritative state + prediction/interpolation; approved character + arena.
3. **Combat & practice:** weapons/firing/ammo/reload/damage/respawn; jump/sprint; weapon switch (+ optional ability); practice targets (stationary + moving) + bots if feasible.
4. **Playability & reliability:** real-device multi-touch + pairing; disconnect/reconnect/restart/room-loss; profile render/CPU/mem/net; tune input & snapshot rates; polish lobby/countdown/results/rematch.
5. **Free-tier deploy & demo:** Vercel + Render Free; env + health; optional UptimeRobot; verify sleep/restart behavior; multi-player test over different networks.

---

## 10. Technical decisions (confirmed vs default)

| Area | Decision | Status |
|---|---|---|
| Language | TypeScript | confirmed |
| Runtime/tooling | Bun (server + dev) | confirmed |
| Backend server | `Bun.serve()` HTTP + WebSocket | confirmed |
| Transport | native WebSockets | confirmed |
| Frontend | vanilla HTML/CSS/TS, no React | confirmed |
| Bundler | **Vite** (multi-page static build for Vercel) | **default** (swap for `bun build` if preferred) |
| 3D | Three.js | recommended; validate |
| Physics | Rapier | recommended; validate |
| Protocol | JSON v1 | confirmed; binary later if needed |
| Storage | in-memory, one instance | confirmed MVP |
| DB / Redis | none | confirmed MVP |
| Monorepo | Bun workspaces | **default** |
| Camera | first-person | confirmed |

Items marked **default** are reasonable starting choices, not user-approved mandates — change freely.
