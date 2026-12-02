# Deploy — Arena Shooter

Two supported shapes:

- **Single-service (recommended):** ONE Render service serves the built frontend
  *and* the WebSocket game server. Laptop and phone share one `https://` URL —
  no Vercel step, no origin wiring, no build-time env vars.
- **Split (optional):** `web/` → Vercel (static), `server/` → Render (WS server),
  wired together with `VITE_SERVER_URL` + `ALLOWED_ORIGINS`.

Everything below assumes the repo is pushed to GitHub first (step 0).

## 0. Push the repo

No accounts are needed beyond a normal GitHub login (git Credential Manager
pops a browser on first push).

```powershell
git remote add origin https://github.com/<you>/arena-shooter.git
git push -u origin main
```

## 1. Render — single-service (everything)

1. https://dashboard.render.com → **New +** → **Blueprint** → pick the repo.
   (Blueprint reads `render.yaml` at the REPO ROOT — that location is required
   for Render's Blueprint auto-detection; the Docker build context is already
   set to the repo root, which the workspace build needs.)
   - Manual alternative: **New +** → **Web Service**: Runtime **Docker**,
     Dockerfile Path `./server/Dockerfile`, Docker Build Context Directory
     `repo root`, Health Check Path `/health`, Plan **Free**.
2. Env vars — **none are required**. The defaults in `render.yaml` equal
   `server/src/config.ts`. Render injects `PORT` (do **not** set it).
   `ALLOWED_ORIGINS` stays empty: the origin gate accepts same-origin
   automatically (page + socket share this service's host). `NODE_ENV` is set
   to `production` by the blueprint.
3. Deploy. The image builds the frontend inside itself (`bun run --cwd web build`)
   and serves it via `STATIC_DIR=/app/web/dist` — no frontend deploy step at all.
4. Verify:

```powershell
curl https://<service-name>.onrender.com/health     # {"ok":true,...}
```

Open `https://<service-name>.onrender.com` on the laptop — create a room, scan
the QR with the phone (it opens the same domain — the socket connects
automatically), play.

> Free tier: the first request after ~15 min idle takes ~1 min (cold start) and
> in-memory rooms/sessions die on any restart — clients show `sessionEnded` and
> rejoin. See `ARCHITECTURE.md §8` for the keep-warm option.

## 2. Vercel — split frontend (optional, only if you want it)

1. Import the repo; **Root Directory = `web`**; Framework **Vite**.
2. Environment Variables (Production + Preview):
   `VITE_SERVER_URL = wss://<render-service-name>.onrender.com`
   (build-time; edits require a redeploy).
3. Deploy, then **back on Render** set:
   `ALLOWED_ORIGINS = https://<project>.vercel.app` (comma-separate more
   origins as needed, no trailing slash) and **Manual Deploy → Deploy latest
   commit** (env changes need a new deploy).

## 3. Local production-shaped run

```powershell
bun run --cwd web build     # -> web/dist
bun run dev:server          # :8080 serves pages + WS on one origin
```

Phone on the same Wi-Fi: open `http://<LAN-IP>:8080` — the socket resolves to
the page's own origin. To point the socket at a tunnel instead, append
`?server=ws://host:port` to any page URL (persisted in localStorage).

## 4. Rebuild the backend image locally

```powershell
docker build -f server/Dockerfile -t arena-shooter:local .
docker run -p 8080:8080 arena-shooter:local
curl http://localhost:8080/health
```

## 5. Rollback / redeploy

Render keeps every deploy — Dashboard → your service → **Manual Deploy** →
pick a previous commit, or **Deploy latest commit** to re-run the current head.

## 6. Production checklist

- [ ] `/health` green on the public URL.
- [ ] Laptop: create room → QR → phone pairs → countdown → match → results →
      rematch (single-service: all on the same domain).
- [ ] Phone stays connected after locking/unlocking the screen (reconnect
      resumes to the same player).
- [ ] After a Render restart (Manual Deploy while playing): both clients show a
      clean ended/reconnect UI, never a frozen screen.
- [ ] WSS in production: the page is `https://`, so the socket is `wss://`
      automatically (no mixed-content block).