/**
 * Landing page wiring. Stashes the chosen name/room into sessionStorage and
 * routes to the lobby or the practice page. The lobby page opens the socket.
 *
 * Routes keep their exact contract (the lobby reads them back verbatim):
 *   sessionStorage: arena.name · arena.intent · arena.code
 *     arena.intent = 'create'  → createRoom (the default ffa room)
 *                   = 'join'    → joinRoom with arena.code
 *                   = 'duel'    → createRoom {mode:'duel'} — a private 1v1
 * Practice does not route through the lobby: practice.html creates its own
 * practice room (mode 'practice') on the server.
 *
 * Polish over the bare bones:
 *  - the display name is remembered (localStorage) so returning players don't
 *    retype it,
 *  - the room code is upper-cased and stripped to the code alphabet as it is
 *    typed, and Join stays disabled until the code could actually be real,
 *  - Enter in the name field creates (or joins, if a full code is already in),
 *    Enter in the code field joins — an unfinished code focuses itself and says
 *    why instead of silently starting a new room.
 */
const $ = (id: string) => document.getElementById(id)!;
const nameInput = $('name') as HTMLInputElement;
const codeInput = $('code') as HTMLInputElement;
const createBtn = $('create') as HTMLButtonElement;
const joinBtn = $('join') as HTMLButtonElement;
const duelBtn = $('duel') as HTMLButtonElement;
const practiceBtn = $('practice') as HTMLButtonElement;
const codeHint = $('code-hint');

const NAME_KEY = 'arena.name';
/** Room codes are 4 characters (see server/src/util/ids.ts). */
const CODE_LEN = 4;

/** Inline, non-blocking explanation of the 4-character rule. */
const HINT_DEFAULT = codeHint?.textContent ?? '';
let hintTimer = 0;
function nudgeCode(): void {
  codeInput.focus();
  codeInput.select();
  if (!codeHint) return;
  codeHint.textContent = `Room codes are ${CODE_LEN} characters — keep typing.`;
  codeHint.classList.add('is-alert');
  window.clearTimeout(hintTimer);
  hintTimer = window.setTimeout(() => {
    codeHint.textContent = HINT_DEFAULT;
    codeHint.classList.remove('is-alert');
  }, 3200);
}

// Remember the name across visits (sessionStorage is per-tab; the lobby reads it).
try {
  const remembered = localStorage.getItem(NAME_KEY);
  if (remembered) nameInput.value = remembered;
} catch {
  /* storage unavailable — the field just starts empty */
}

function syncJoin(): boolean {
  const ready = codeInput.value.length >= CODE_LEN;
  joinBtn.disabled = !ready;
  return ready;
}

codeInput.addEventListener('input', () => {
  const upper = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (upper !== codeInput.value) codeInput.value = upper;
  syncJoin();
});

function go(intent: 'create' | 'join' | 'duel'): void {
  if (intent === 'join' && codeInput.value.length < CODE_LEN) {
    nudgeCode();
    return;
  }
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

createBtn.addEventListener('click', () => go('create'));
joinBtn.addEventListener('click', () => go('join'));
duelBtn.addEventListener('click', () => go('duel'));
practiceBtn.addEventListener('click', () => (location.href = '/practice.html'));

// Enter: from the name field, a complete code means "join", otherwise "create";
// from the code field it always means "join" — an unfinished code explains itself.
nameInput.addEventListener('keydown', (e: KeyboardEvent) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  go(syncJoin() ? 'join' : 'create');
});
codeInput.addEventListener('keydown', (e: KeyboardEvent) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  go('join');
});

syncJoin();