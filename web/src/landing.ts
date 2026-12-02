/**
 * Landing page wiring. Stashes the chosen name/room into sessionStorage and
 * routes to the lobby or practice page. The lobby page opens the socket.
 *
 * Small polish only: the display name is remembered (localStorage) so returning
 * players don't retype it, the room code is upper-cased as it is typed, Enter
 * submits, and Join stays disabled until the code is long enough to be real.
 */
const $ = (id: string) => document.getElementById(id)!;
const nameInput = $('name') as HTMLInputElement;
const codeInput = $('code') as HTMLInputElement;
const joinBtn = $('join') as HTMLButtonElement;

const NAME_KEY = 'arena.name';

// Remember the name across visits (sessionStorage is per-tab; the lobby reads it).
try {
  const remembered = localStorage.getItem(NAME_KEY);
  if (remembered) nameInput.value = remembered;
} catch {
  /* storage unavailable — the field just starts empty */
}

codeInput.addEventListener('input', () => {
  const upper = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (upper !== codeInput.value) codeInput.value = upper;
  joinBtn.disabled = upper.length < 4;
});

function go(intent: 'create' | 'join') {
  if (intent === 'join' && codeInput.value.length < 4) return;
  const name = nameInput.value.trim() || 'Player';
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    /* ignore */
  }
  sessionStorage.setItem('arena.name', name);
  sessionStorage.setItem('arena.intent', intent);
  if (intent === 'join') sessionStorage.setItem('arena.code', codeInput.value.toUpperCase());
  location.href = '/lobby.html';
}

$('create').addEventListener('click', () => go('create'));
joinBtn.addEventListener('click', () => go('join'));
$('practice').addEventListener('click', () => (location.href = '/practice.html'));

for (const input of [nameInput, codeInput]) {
  input.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key !== 'Enter') return;
    go(codeInput.value.length >= 4 ? 'join' : 'create');
  });
}

joinBtn.disabled = true;