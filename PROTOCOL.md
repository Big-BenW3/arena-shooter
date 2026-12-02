# Wire Protocol

Every WebSocket frame between a browser client and the Bun server is a single
JSON object with a `t` discriminator. The shapes live in
`packages/shared/src/protocol.ts` and are imported by both sides, so the
contract cannot drift. Bump `PROTOCOL_VERSION` (`packages/shared/src/constants.ts`)
on any breaking change. Version: **3** (resume handshake, results/rematch, room modes + entity kinds).

## Client → Server

| `t` | From | Payload | Meaning |
| --- | --- | --- | --- |
| `createRoom` | laptop | `name: string`, `mode?: 'ffa'\|'duel'\|'practice'` | Create a room; the sender becomes host. `mode` omitted = `ffa`; `duel` = private 1v1 (2 players); `practice` = solo drills (targets + one bot, phone-paired like a match). |
| `joinRoom` | laptop | `roomCode`, `name` | Join an existing room as a player. |
| `hello` | controller | `role: 'controller'`, `token` | Phone attaches using a **pairing token** minted for a specific laptop/player. |
| `requestPairing` | laptop | — | Ask for a fresh pairing token + QR URL. |
| `ready` | laptop | `ready: boolean` | Toggle this player's ready flag. |
| `startMatch` | laptop (host) | — | Start the match (server enforces host + phase). |
| `input` | controller | `input: InputState` | One controller sample: `seq`, `ts`, `move{x,y}`, `look{dx,dy}`, `held{fire,sprint}`, `edges[]`. |
| `ping` | both | `ts: number` | Liveness probe; answered with `pong`. |
| `resume` | both | `role`, `playerId`, `roomCode`, `token` | Re-attach this socket to an existing player (see below). |
| `rematch` | laptop (host) | — | Request a rematch from the results screen. |

## Server → Client

| `t` | To | Payload | Meaning |
| --- | --- | --- | --- |
| `welcome` | both | `playerId`, `roomCode`, `role`, `resumeToken` | Bound to a player. Mints a fresh **resume token** on every welcome. |
| `pairingToken` | laptop | `token`, `controllerUrl`, `expiresIn` | Single-use pairing token + the QR URL and its TTL (seconds). |
| `controllerBound` | laptop | `playerId` | A phone controller paired with this player. |
| `lobby` | laptop | `lobby: LobbyState` | Room/lobby snapshot on any change (players, readiness, phase, host). |
| `countdown` | laptop | `n: number` | Seconds remaining before the match starts. |
| `snapshot` | laptop | `snapshot: Snapshot` | One world frame: `tick`, `time`, `entities[]`. |
| `ack` | laptop | `authState: AuthState` | Authoritative local-player state + last applied input `seq`. |
| `connState` | both | `state: ConnStateValue` | Connection lifecycle: `connecting`, `connected`, `paired`, `reconnecting`, `disconnected`. |
| `sessionEnded` | both | `reason: SessionEndedReason` | Session over: `serverRestart`, `roomClosed`, `kicked`, `idleTimeout`. |
| `pong` | both | `ts: number` | Reply to `ping`. |
| `error` | both | `code: string`, `message: string` | Recoverable rejection (see error codes). |
| `results` | laptop | `scores: ScoreEntry[]` | End-of-match scoreboard. Each entry: `playerId`, `name`, `character`, `kills`, `deaths`, `score`. |

## Resume flow

Resume is **single-flight**: a resume token is consumed the moment it succeeds
or fails, so a retry presents a *new* token from the resulting `welcome`. It is
a re-bind credential, not a session.

**Laptop (page navigation, e.g. lobby → game.html):**

1. Laptop sends `createRoom` / `joinRoom`; server replies `welcome` containing
   `resumeToken`.
2. Client stores the token in `sessionStorage` (survives same-tab navigation,
   cleared on tab close) and keeps its `playerId` + `roomCode` alongside it.
3. Client navigates `lobby.html` → `game.html` and opens a new socket.
4. On open it sends `resume` with the stored `role: 'laptop'`, `playerId`,
   `roomCode`, `token`.
   - Server re-binds the socket and replies `welcome` **with a new
     `resumeToken`**, followed by `lobby` / `snapshot` as appropriate.
   - Otherwise it replies `error` with code `resume_failed`; the client then
     falls back to a fresh `createRoom` / `joinRoom`.
5. Any later resume uses the newest token.

**Phone controller (dropped connection):**

1. Phone opens `controller.html?token=…`, sends `hello` with the pairing
   token; server replies `welcome` (plus `controllerBound` to the laptop) and
   a `resumeToken`.
2. Client stores that resume token. If the socket drops (tunnel restart,
   network change, phone sleep), it reconnects and sends `resume` with
   `role: 'controller'`, `playerId`, `roomCode` and the stored token.
3. A fresh `welcome` rotates the token again; if the resume is rejected
   (`resume_failed`, `gone`, `no_room`) the pairing is dead and the phone must
   re-scan the QR to get a new pairing token.

**Server restart:** the server cannot honour an in-memory binding, so it
notifies every client with `sessionEnded` (`reason: 'serverRestart'`) and drops
the sockets. There is **no resume** — stored resume tokens are dead; clients
return to the lobby and create/join a new room.

## Pairing token vs resume token

| | Pairing token | Resume token |
| --- | --- | --- |
| Issued | `pairingToken` message, on `requestPairing` | Every `welcome` message |
| Used by | `hello` (controller only) | `resume` (laptop or controller) |
| Purpose | Bind a **new** phone to an existing player | Re-bind an **existing** socket to the same player |
| Lifetime | Short, single-use, TTL in `expiresIn` (see `PAIRING_TOKEN_TTL_MS`) | Short-lived, single-flight; rotates on each `welcome` |
| Stored | Copy travels via the QR URL only | `sessionStorage` |

## Error codes

Codes are **server-defined strings** — this table documents the ones the server
emits; new codes may be added without a protocol-version bump, and clients must
handle an unknown code by showing `message` and treating it as a soft failure.

| Code | Meaning |
| --- | --- |
| `bad_json` | Frame was not valid JSON. |
| `no_room` | No room matches the given `roomCode` (or it was cleaned up). |
| `room_full` | Room is at `maxPlayers`. |
| `bad_token` | Pairing token unknown, expired, or already consumed. |
| `gone` | Target player / room no longer exists (resume impossible). |
| `not_host` | Caller is not the room host (`startMatch`, `rematch`) or the phase forbids it. |
| `resume_failed` | Resume token unknown, expired, consumed, or the binding no longer exists — create/join again. |

## Examples

One controller `input` sample (rate-limited to `RATES.INPUT_MAX` while input
changes), with a `jump` edge:

```json
{ "t": "input", "input": { "seq": 4812, "ts": 1730563200142,
  "move": { "x": 0.42, "y": 1 }, "look": { "dx": 0.031, "dy": -0.008 },
  "held": { "fire": true, "sprint": false }, "edges": ["jump"] } }
```

Phone reconnect: `resume` → `welcome` (token rotates) → later `results`.

```json
// phone → server
{ "t": "resume", "role": "controller",
  "playerId": "p_9f3c1a", "roomCode": "AB3K", "token": "rt_7c21b0e4d5" }

// server → phone, then to laptops once the match ends
{ "t": "welcome", "playerId": "p_9f3c1a", "roomCode": "AB3K",
  "role": "controller", "resumeToken": "rt_e55109af7b" }

{ "t": "results", "scores": [
  { "playerId": "p_9f3c1a", "name": "Kira", "character": "pip",
    "kills": 12, "deaths": 4, "score": 1840 },
  { "playerId": "p_2d77b4", "name": "Mochi", "character": "chonk",
    "kills": 7, "deaths": 9, "score": 1150 }
] }
```