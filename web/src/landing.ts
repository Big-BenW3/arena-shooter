/**
 * Landing page wiring. Stashes the chosen name/room into sessionStorage and
 * routes to the lobby or practice page. The lobby page opens the socket.
 */
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const name = $('name') as HTMLInputElement;
const code = $('code') as HTMLInputElement;

function go(intent: 'create' | 'join') {
  sessionStorage.setItem('arena.name', name.value || 'Player');
  sessionStorage.setItem('arena.intent', intent);
  if (intent === 'join') sessionStorage.setItem('arena.code', code.value.toUpperCase());
  location.href = '/lobby.html';
}

$('create').addEventListener('click', () => go('create'));
$('join').addEventListener('click', () => go('join'));
$('practice').addEventListener('click', () => (location.href = '/practice.html'));
