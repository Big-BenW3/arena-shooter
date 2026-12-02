/**
 * THE WIRE CONTRACT. Every WebSocket message between browser clients and the
 * Bun server is one of these tagged unions. Defined once here and imported by
 * both `server/` and `web/` so the protocol can never drift.
 *
 * Convention: every message has a `t` discriminator. JSON-encoded in v1.
 */
import type { InputState } from './input';
import type { Snapshot, AuthState, CharacterId } from './snapshot';
import type { LobbyState, Role, SessionEndedReason } from './rooms';
import type { ConnStateValue } from './constants';

/* ----------------------------- Client → Server ---------------------------- */

export interface CreateRoomMsg {
  t: 'createRoom';
  name: string;
  /** Room mode. Omitted = 'ffa'. 'duel' = private 1v1; 'practice' = solo drills. */
  mode?: import('./rooms').RoomMode;
}
export interface JoinRoomMsg {
  t: 'joinRoom';
  roomCode: string;
  name: string;
}
/** Phone attaches using a pairing token minted for a specific laptop/player. */
export interface HelloControllerMsg {
  t: 'hello';
  role: Extract<Role, 'controller'>;
  token: string;
}
export interface RequestPairingMsg {
  t: 'requestPairing';
}
export interface ReadyMsg {
  t: 'ready';
  ready: boolean;
}
export interface StartMatchMsg {
  t: 'startMatch';
}
export interface InputMsg {
  t: 'input';
  input: InputState;
}
export interface PingMsg {
  t: 'ping';
  ts: number;
}
/** Re-attach an existing socket after navigation or a dropped connection. The
 *  client presents the resumeToken it received in its last `welcome` (or the
 *  bind token issued at pairing for a controller). Single-flight: the server
 *  re-binds this socket to that playerId or replies error 'resume_failed'. */
export interface ResumeMsg {
  t: 'resume';
  /** Which socket role is resuming. */
  role: Role;
  playerId: string;
  roomCode: string;
  token: string;
}
/** Host-only: request a rematch (server enforces host + phase). */
export interface RematchMsg {
  t: 'rematch';
}

export type ClientMessage =
  | CreateRoomMsg
  | JoinRoomMsg
  | HelloControllerMsg
  | RequestPairingMsg
  | ReadyMsg
  | StartMatchMsg
  | InputMsg
  | PingMsg
  | ResumeMsg
  | RematchMsg;

/* ----------------------------- Server → Client ---------------------------- */

export interface WelcomeMsg {
  t: 'welcome';
  playerId: string;
  roomCode: string;
  role: Role;
  /** Fresh single-flight rebind token minted on EVERY welcome (create/join/
   *  hello/resume). The client stores it (sessionStorage) and presents it in
   *  a later `resume` to re-attach to the same player. Rotates each time. */
  resumeToken: string;
}
export interface PairingTokenMsg {
  t: 'pairingToken';
  token: string;
  /** Full URL to encode in the QR (controller page + token). */
  controllerUrl: string;
  /** Seconds until the token expires. */
  expiresIn: number;
}
export interface ControllerBoundMsg {
  t: 'controllerBound';
  playerId: string;
}
export interface LobbyMsg {
  t: 'lobby';
  lobby: LobbyState;
}
export interface CountdownMsg {
  t: 'countdown';
  n: number;
}
export interface SnapshotMsg {
  t: 'snapshot';
  snapshot: Snapshot;
}
export interface AckMsg {
  t: 'ack';
  authState: AuthState;
}
export interface ConnStateMsg {
  t: 'connState';
  state: ConnStateValue;
}
export interface SessionEndedMsg {
  t: 'sessionEnded';
  reason: SessionEndedReason;
}
export interface PongMsg {
  t: 'pong';
  ts: number;
}
export interface ErrorMsg {
  t: 'error';
  code: string;
  message: string;
}
/** One row of the end-of-match scoreboard. */
export interface ScoreEntry {
  playerId: string;
  name: string;
  character: CharacterId;   // already imported from './snapshot'
  kills: number;
  deaths: number;
  score: number;
}
export interface ResultsMsg {
  t: 'results';
  scores: ScoreEntry[];
}

export type ServerMessage =
  | WelcomeMsg
  | PairingTokenMsg
  | ControllerBoundMsg
  | LobbyMsg
  | CountdownMsg
  | SnapshotMsg
  | AckMsg
  | ConnStateMsg
  | SessionEndedMsg
  | PongMsg
  | ErrorMsg
  | ResultsMsg;

/* ------------------------------- Helpers ---------------------------------- */

export function encode(msg: ClientMessage | ServerMessage): string {
  return JSON.stringify(msg);
}

export function decode<T = ClientMessage | ServerMessage>(raw: string): T {
  return JSON.parse(raw) as T;
}

export type { CharacterId };
