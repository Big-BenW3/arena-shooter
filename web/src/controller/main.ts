/**
 * Phone controller bootstrap. Reads the pairing token from the QR URL, opens
 * the socket, says hello as a controller, wires the pointer router to the
 * joystick / look area / buttons, starts the input sender, and draws the HUD.
 */
import { Connection } from '../net/Connection';
import { attachPointerRouter, type PointerRouter, type PointerSample } from './pointer';
import { Joystick } from './Joystick';
import { LookArea } from './LookArea';
import { Buttons } from './Buttons';
import { InputSender } from './InputSender';

const canvas = document.getElementById('pad') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const connEl = document.getElementById('conn')!;

const WITH_ABILITY = false; // enable if the approved design uses abilities
const stick = new Joystick();
const look = new LookArea();
const buttons = new Buttons();

function resize() {
  canvas.width = window.innerWidth * devicePixelRatio;
  canvas.height = window.innerHeight * devicePixelRatio;
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  buttons.layout(window.innerWidth, window.innerHeight, WITH_ABILITY);
}
window.addEventListener('resize', resize);
resize();

// --- routing: left third = joystick, buttons take priority, else look ---
const router: PointerRouter = {
  claim(p: PointerSample) {
    const btn = buttons.hit(p);
    if (btn) return btn;
    if (p.x < window.innerWidth * 0.4 && !stick.active) return 'joystick';
    return 'look';
  },
  onDown(owner, p) {
    if (owner === 'joystick') stick.press(p);
    else if (owner === 'look') look.press(p);
    else buttons.press(owner);
  },
  onMove(owner, p) {
    if (owner === 'joystick') stick.move(p);
    else if (owner === 'look') look.move(p);
  },
  onUp(owner) {
    if (owner === 'joystick') stick.release();
    else if (owner === 'look') look.release();
    else buttons.release(owner);
  },
};
attachPointerRouter(canvas, router);

// --- connection + pairing ---
const token = new URLSearchParams(location.search).get('token') ?? '';
const conn = new Connection();
const sender = new InputSender(conn, stick, look, buttons);

conn.onStateChange((s) => {
  connEl.textContent = s === 'open' ? 'connected' : s;
  if (s === 'open') conn.send({ t: 'hello', role: 'controller', token });
}).onMessage((msg) => {
  if (msg.t === 'welcome') { connEl.textContent = 'paired ✓'; sender.start(); }
  if (msg.t === 'error') connEl.textContent = msg.message;
  if (msg.t === 'sessionEnded') { connEl.textContent = 'session ended'; sender.stop(); }
});
conn.connect();

// --- HUD render loop (visual feedback only; input is sent on its own cadence) ---
function frame() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  stick.draw(ctx);
  buttons.draw(ctx);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
