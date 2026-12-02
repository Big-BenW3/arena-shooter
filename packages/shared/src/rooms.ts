/**
 * Room / player / lobby DTOs shared between server and clients. These describe
 * what the lobby UI renders; authoritative room logic lives server-side.
 */

export type Role = 'laptop' | 'controller';

/** Room mode, chosen at creation. 'ffa' = the default free-for-all lobby,
 *  'duel' = private 1v1 (2 players, code shared with the opponent),
 *  'practice' = solo drills (server-side targets + one bot, phone-paired). */
export type RoomMode = 'ffa' | 'duel' | 'practice';

/** Readiness + connection status shown per player in the lobby. */
export interface PlayerStatus {
  playerId: string;
  name: string;
  character: import('./snapshot').CharacterId;
  /** Laptop game-client socket connected. */
  connected: boolean;
  /** Phone controller bound to this player. */
  controllerPaired: boolean;
  /** Player has marked themselves ready. */
  ready: boolean;
  /** Is this player the room host? */
  host: boolean;
}

/** Snapshot of a room's lobby, sent to laptop clients on any change. */
export interface LobbyState {
  roomCode: string;
  hostId: string;
  maxPlayers: number;
  players: PlayerStatus[];
  phase: import('./snapshot').MatchPhase;
  /** How this room was created (drives lobby badges + start rules). */
  mode: RoomMode;
}

/** Why a session ended — drives the reconnect/ended UI. */
export type SessionEndedReason =
  | 'serverRestart'
  | 'roomClosed'
  | 'kicked'
  | 'idleTimeout';
