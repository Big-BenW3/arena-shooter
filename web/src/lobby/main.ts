/**
 * Lobby controller (laptop side). Opens the socket, creates/joins the room,
 * requests a pairing token → QR, renders the player list + readiness, and lets
 * the host start the match (which routes everyone to the game client).
 *
 * Resume credentials: every `welcome` (createRoom / joinRoom) carries a fresh
 * single-flight `resumeToken`. We store it with the playerId + roomCode so the
 * game page (a NEW socket after navigating away) can send `resume` as its
 * first frame and re-bind to the same player — see game/NetClient.ts.
 */
import type { ServerMessage, LobbyState, PlayerStatus } from '@arena/shared';
import { Connection } from '../net/Connection';
import { saveCredentials, clearCredentials } from '../net/session';
import { renderQR } from './qr';

const $ = (id: string) => document.getElementById(id)!;
const conn = new Connection();

let ready = false;
let myId = '';
let isHost = false;
/** Lobby phase — Start is host-only AND lobby/ready-phase only. */
let phase: LobbyState['phase'] = 'lobby';
/** Pairing tokens are single-use: show a hint while a fresh one is pending. */
let pairingPending = false;

conn.onMessage(handle).onStateChange((s) => {
  if (s === 'open') hello();
  else $('status').textContent = s === 'reconnecting' ? 'reconnecting…' : 'disconnected';
});
conn.connect();

function hello() {
  const name = sessionStorage.getItem('arena.name') ?? 'Player';
  const intent = sessionStorage.getItem('arena.intent');
  if (intent === 'join') {
    conn.send({ t: 'joinRoom', roomCode: sessionStorage.getItem('arena.code') ?? '', name });
  } else {
    conn.send({ t: 'createRoom', name });
  }
}

function handle(msg: ServerMessage) {
  switch (msg.t) {
    case 'welcome':
      myId = msg.playerId;
      $('code').textContent = msg.roomCode;
      // Rotate + persist so game.html can resume into this exact player.
      saveCredentials({ resumeToken: msg.resumeToken, playerId: msg.playerId, roomCode: msg.roomCode });
      // Immediately offer a controller QR.
      requestPairing();
      break;
    case 'pairingToken':
      pairingPending = false;
      ($('repair') as HTMLButtonElement).disabled = false;
      renderQR($('qr'), msg.controllerUrl);
      $('pair-hint').textContent = `Scan with your phone camera · valid ${msg.expiresIn}s`;
      break;
    case 'controllerBound':
      // Lobby update reflects the pairing; nothing extra to do here.
      break;
    case 'lobby':
      renderLobby(msg.lobby);
      break;
    case 'countdown':
      if (msg.n > 0) {
        $('countdown').hidden = false;
        $('countdown-n').textContent = String(msg.n);
      } else {
        goToGame();
      }
      break;
    case 'sessionEnded':
      // Nothing to resume into — drop the credentials and go home.
      clearCredentials();
      $('countdown').hidden = true;
      alert(`Session ended (${msg.reason}). Create or join a new room.`);
      location.href = '/';
      break;
    case 'error':
      if (msg.code === 'resume_failed') {
        // This page never resumes, so a stale token simply means: start fresh.
        clearCredentials();
        hello();
        return;
      }
      alert(msg.message);
      break;
  }
}

function requestPairing() {
  pairingPending = true;
  ($('repair') as HTMLButtonElement).disabled = true; // tokens are single-use
  $('pair-hint').textContent = 'Requesting a fresh code…';
  conn.send({ t: 'requestPairing' });
}

function renderLobby(lobby: LobbyState) {
  phase = lobby.phase;
  isHost = lobby.hostId === myId;
  const me = lobby.players.find((p) => p.playerId === myId);
  if (me) ready = me.ready; // the server owns the flag, the click only proposes it
  const ul = $('players');
  ul.replaceChildren(...lobby.players.map((p) => playerRow(p)));
  const start = $('start') as HTMLButtonElement;
  start.hidden = !(isHost && phase === 'lobby');
  $('ready').classList.toggle('on', ready);
  $('wait-note').textContent = unpairedNote(lobby.players);
  // The countdown's final frame normally drives the navigation; if it is ever
  // missed (tab wake, dropped frame), the phase does it instead.
  if (phase === 'live' || phase === 'results') goToGame();
}

let navigating = false;
function goToGame(): void {
  if (navigating) return;
  navigating = true;
  location.href = '/game.html';
}

function unpairedNote(players: PlayerStatus[]): string {
  const waiting = players.filter((p) => !p.controllerPaired);
  if (waiting.length === 0) return 'Everyone has a phone 🎮';
  const names = waiting.map((p) => p.name).join(', ');
  return `Waiting for 📱 — ${names}`;
}

function playerRow(p: PlayerStatus): HTMLLIElement {
  const li = document.createElement('li');
  const name = document.createElement('b');
  name.textContent = p.name;
  li.append(name);
  if (p.host) li.append(span('👑 host', 'ok'));
  li.append(span(p.connected ? '💻 laptop on' : '💻 laptop off', p.connected ? 'ok' : 'no'));
  li.append(
    span(
      p.controllerPaired ? '🎮 phone paired' : '🎮 waiting for 📱',
      p.controllerPaired ? 'ok' : 'no',
    ),
  );
  li.append(span(p.ready ? '✓ ready' : '… not ready', p.ready ? 'ok' : 'no'));
  return li;
}

function span(text: string, cls: string): HTMLSpanElement {
  const el = document.createElement('span');
  el.textContent = text;
  el.className = cls;
  return el;
}

$('ready').addEventListener('click', () => {
  ready = !ready;
  conn.send({ t: 'ready', ready });
});
$('start').addEventListener('click', () => {
  if (isHost && phase === 'lobby') conn.send({ t: 'startMatch' });
});
$('repair').addEventListener('click', () => requestPairing());