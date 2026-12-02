/**
 * Static file serving for the single-service deployment.
 *
 * ONE Render service serves BOTH the built frontend (web/dist — the Vercel
 * bundle) and the WebSocket game server, so laptop and phone share a single
 * origin: no CORS wiring, no build-time server URL, and the phone can reach
 * the game from the same URL the laptop used. This is the deployment mode the
 * user tests on; the split deployment (web → Vercel, server → Render) keeps
 * working too — the pages simply live on another origin then.
 *
 * Rules kept deliberately boring:
 *  - only GET/HEAD;
 *  - no path traversal (every candidate is resolved + verified inside the dir);
 *  - hashed /assets/* are immutable-cached, HTML is never cached;
 *  - `/lobby` and `/game`-style extension-less paths try `path + '.html'`
 *    (Vercel's cleanUrls behavior) before falling back to index.html.
 */
import { join, normalize, resolve, sep } from 'node:path';
import { statSync } from 'node:fs';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

/** The pages of the multi-page build (direct entry points that must resolve). */
const PAGES = new Set(['index.html', 'lobby.html', 'game.html', 'controller.html', 'practice.html']);

export class StaticFiles {
  private readonly root: string;

  constructor(dir: string) {
    this.root = resolve(dir);
  }

  /** True when the directory exists (the web build ran / was copied). */
  get enabled(): boolean {
    try {
      return Bun.file(join(this.root, 'index.html')).size > 0;
    } catch {
      return false;
    }
  }

  /** Resolve a request pathname to a file inside the root, or null. */
  private resolvePath(pathname: string): string | null {
    let p = decodeURIComponent(pathname);
    if (p.endsWith('/')) p += 'index.html';
    // Candidate order: exact file, then the cleanUrls `+ .html` form, then a
    // final fallback to index.html for anything unknown (extension-less GETs).
    const candidates = [p, `${p}.html`, 'index.html'];
    for (const candidate of candidates) {
      const full = resolve(this.root, normalize('.' + sep + candidate));
      // Containment check: the resolved path must stay inside the root.
      if (full !== this.root && !full.startsWith(this.root + sep)) continue;
      // Must be an existing regular FILE (a directory would 500 on read).
      try {
        if (!statSync(full).isFile()) continue;
      } catch {
        continue; // does not exist
      }
      return full;
    }
    return null;
  }

  /** Build a response for a static request, or null when nothing matches. */
  respond(pathname: string, method: string): Response | null {
    if (method !== 'GET' && method !== 'HEAD') return null;
    const full = this.resolvePath(pathname);
    if (!full) return null;

    const ext = full.slice(full.lastIndexOf('.')).toLowerCase();
    const type = MIME[ext] ?? 'application/octet-stream';
    const relative = full.slice(this.root.length).replace(/\\/g, '/');
    const isPage = PAGES.has(relative.replace(/^\//, '')) || relative === '/index.html';
    const hashed = relative.startsWith('/assets/');

    const headers: Record<string, string> = {
      'Content-Type': type,
      // Pages must revalidate (the resume token / QR flow rewrites often);
      // hashed bundles can be cached forever.
      'Cache-Control': hashed
        ? 'public, max-age=31536000, immutable'
        : isPage
          ? 'no-cache'
          : 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    };
    const file = Bun.file(full);
    if (method === 'HEAD') return new Response(null, { status: 200, headers });
    return new Response(file, { status: 200, headers });
  }
}