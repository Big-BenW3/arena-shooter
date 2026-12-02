/** Renders a pairing QR (controller URL + token) into an element. */
import QRCode from 'qrcode';

export async function renderQR(el: HTMLElement, url: string): Promise<void> {
  const canvas = document.createElement('canvas');
  await QRCode.toCanvas(canvas, url, { width: 200, margin: 1 });
  el.replaceChildren(canvas);
}
