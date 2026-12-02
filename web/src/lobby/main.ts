/**
 * Lobby controller (laptop side). Opens the socket, creates/joins the room,
 * requests a pairing token → QR, renders the player list + readiness, and lets
 * the host start the match (which routes everyone to the game client).
 */
import type { ServerMessage, LobbyState } from '@arena/shared';
import { Connection } from '../net/Connection';
import { renderQR } from './qr';

const $ = (id: string) => document.getElementById(id)!;
const conn = new Connection();

let ready = false;
let myId = '';
let isHost = false;

conn.onMessage(handle).onStateChange((s) => {
  if (s === 'open') hello();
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
      conn.send({ t: 'requestPairing' }); // immediately offer a controller QR
      break;
    case 'pairingToken':
      renderQR($('qr'), msg.controllerUrl);
      break;
    case 'lobby':
      renderLobby(msg.lobby);
      break;
    case 'controllerBound':
      // Controller paired — lobby update will reflect it.
      break;
    case 'countdown':
      if (msg.n <= 0) location.href = '/game.html';
      break;
    case 'error':
      alert(msg.message);
      break;
  }
}

function renderLobby(lobby: LobbyState) {
  isHost = lobby.hostId === myId;
  const ul = $('players');
  ul.innerHTML = '';
  for (const p of lobby.players) {
    const li = document.createElement('li');
    li.innerHTML =
      `<b>${escapeHtml(p.name)}</b>${p.host ? ' 👑' : ''}` +
      `<span class="${p.controllerPaired ? 'ok' : 'no'}">🎮 ${p.controllerPaired ? 'paired' : 'no controller'}</span>` +
      `<span class="${p.ready ? 'ok' : 'no'}">${p.ready ? '✓ ready' : '… not ready'}</span>`;
    ul.appendChild(li);
  }
  ($('start') as HTMLElement).style.display = isHost ? 'inline-block' : 'none';
}

$('ready').addEventListener('click', () => {
  ready = !ready;
  conn.send({ t: 'ready', ready });
});
$('start').addEventListener('click', () => conn.send({ t: 'startMatch' }));

function escapeHtml(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
}
