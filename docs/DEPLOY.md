# Deploying Arena Shooter

Two platforms, two artifacts:

| Piece | Path | Platform | What it is |
|---|---|---|---|
| Frontend | `web/` | **Vercel** | static multi-page Vite build (`web/dist`) |
| Backend | `server/` | **Render** | one Bun Web Service, built from `server/Dockerfile` |
| Shared | `packages/shared/` | both | wire protocol + types, consumed directly as TS |

`README.md` → *Deploy* is the short version. This file is the click-by-click version.
Nothing here deploys for you — every step below is done in a browser.

---

## 0. Before you start

```bash
bun install                 # all workspaces
bun run typecheck           # shared + server + web
bun test                    # 159 tests (retries the timing-sensitive e2e once)
bun run --cwd web build     # -> web/dist (must emit index/lobby/game/controller/practice.html)
```

Push to `main` first: `.github/workflows/ci.yml` runs those four checks on every
push/PR, and both platforms auto-deploy from the repo.

Accounts needed: [Vercel](https://vercel.com) and [Render](https://render.com),
both with the GitHub repo connected. No credit card is required for the Free
tiers used here.

---

## 1. Render (backend)

### Option A — Blueprint (recommended, fastest)

1. Render Dashboard → **New +** → **Blueprint**.
2. Connect the GitHub repo and pick the branch (`main`). Render finds
   `server/render.yaml` (look at `server/` for it).
3. Give the blueprint a name, **Apply**.
4. Render creates the web service with every env var in `render.yaml`,
   then builds: Dockerfile `server/Dockerfile`, **build context = repo root**
   (required — the Dockerfile needs `package.json`, `bun.lock` and the
   workspace manifests).
5. Wait for the build + first deploy (~1–3 min on a warm cache) and confirm
   the service is **Live**.

### Option B — Manual Web Service

1. Render Dashboard → **New +** → **Web Service** → connect the repo.
2. **Runtime: Docker.** **Dockerfile Path:** `./server/Dockerfile`.
   **Docker Build Context Directory:** the repository root (`.`).
3. **Region:** Oregon (Free). **Plan:** Free.
4. **Health Check Path:** `/health`.
5. Add the environment variables (values in parentheses are the defaults,
   all optional except `NODE_ENV`, `ALLOWED_ORIGINS`, `CONTROLLER_ORIGIN`):

   | Key | Value | Notes |
   |---|---|---|
   | `NODE_ENV` | `production` | turns on WebSocket Origin validation |
   | `ALLOWED_ORIGINS` | `https://<your-vercel-url>` | **set after step 2**, no trailing slash, comma-separated |
   | `CONTROLLER_ORIGIN` | `https://<your-vercel-url>` | QR fallback origin when the laptop sends no Origin header |
   | `TICK_RATE` | `30` | Hz |
   | `SNAPSHOT_RATE` | `20` | Hz |
   | `MAX_PLAYERS` | `8` | per room |
   | `PAIRING_TOKEN_TTL` | `120` | seconds |
   | `RESUME_TOKEN_TTL` | `900` | seconds (15 min) |
   | `LAPTOP_GRACE` | `60` | seconds a dropped laptop keeps its slot |
   | `MATCH_DURATION` | `180` | seconds |
   | `KILL_LIMIT` | `25` | kills that end a match |

   Do **not** set `PORT` — Render injects it into the container and the server
   binds it.
6. **Create Web Service.**

### Verify Render

```bash
curl https://<your-service>.onrender.com/health
# {"ok":true,"service":"arena-shooter-server","time":...}
```

Copy the service URL (`https://<name>.onrender.com`). Note the host — the
frontend needs the `wss://` form of it: `wss://<name>.onrender.com`.

> The first request after ~15 min of idleness takes up to ~1 min (cold start on
> Free). That is the health check waking the container; afterwards responses are
> immediate. Sockets stay open as long as frames flow.

---

## 2. Vercel (frontend)

1. Vercel Dashboard → **Add New…** → **Project** → import the same repo.
2. **Root Directory:** `web` ← *critical, this is a monorepo*
3. **Framework Preset:** Vite (`web/vercel.json` already matches: build
   `bun run build`, output `dist`, install `bun install`).
4. **Environment Variables** (Production + Preview):

   | Key | Value |
   |---|---|
   | `VITE_SERVER_URL` | `wss://<your-render-service>.onrender.com` |

   `VITE_*` is inlined **at build time** — changing it requires a **redeploy**,
   not just a save. Use `ws://localhost:8080` locally (`web/.env`, see
   `web/.env.example`).
5. **Deploy.** Vercel builds from the repo root context (Bun workspaces), then
   builds `web/` with Vite.
6. Vercel gives you the URL, e.g. `https://<project>.vercel.app`. Vercel also
   prints the exact origin it used — copy it.

### Verify Vercel

- `https://<project>.vercel.app/` → landing page
- `/lobby`, `/game`, `/practice`, `/controller.html?token=...` all load directly
  (multi-page build, `cleanUrls: true`; **no** SPA rewrite so a controller
  deep-link with a query string still works).
- DevTools → Network: `game.html` opens a WebSocket to the Render URL and the
  status goes `connected`.

---

## 3. Wire the two together (do this once, in order)

The frontend needs the backend URL and the backend needs the frontend origin —
a one-time loop, done twice.

1. **Set the frontend origin on Render:**
   Service → **Environment** → edit
   - `ALLOWED_ORIGINS` = `https://<project>.vercel.app` (no trailing slash)
   - `CONTROLLER_ORIGIN` = the same URL

   Add more origins comma-separated if you use a custom domain or want a
   Vercel **preview** deploy to work:
   `https://<project>.vercel.app,https://<project>-git-main-<you>.vercel.app`
   → **Save** → **Manual Deploy → Deploy latest commit** (env changes only take
   effect on a new deploy/restart).
2. **Set the backend URL on Vercel** (only if you deployed Vercel first with a
   placeholder): Project → **Settings → Environment Variables** →
   `VITE_SERVER_URL` = `wss://<name>.onrender.com` → **Redeploy**.
3. **Smoke test end-to-end:** open the laptop page, **Create Room**, **Connect
   Controller**, scan the QR with the phone — the phone must reach the Render
   URL over `wss://`, so both devices need internet (not just LAN).

If a phone pairs but the laptop stays in `connecting`, the usual cause is a
wrong `VITE_SERVER_URL` (`ws://` instead of `wss://`, or a stale build).
If the laptop gets **403 Forbidden origin** on the WS upgrade, `ALLOWED_ORIGINS`
does not contain the exact origin the browser sent.

---

## 4. Optional: keep the backend warm (UptimeRobot)

Render Free spins the service down after ~15 min without traffic, which costs
the next visitor up to a minute of cold start.

1. <https://uptimerobot.com> → **Add New Monitor**.
2. **Monitor Type:** HTTP(s).
3. **URL:** `https://<your-service>.onrender.com/health`
4. **Monitoring Interval:** every 5 min (Free plan minimum).

`/health` is a pure in-memory JSON response — it touches no rooms, no game
state, no disk (see `server/src/http/health.ts`).

**Best-effort only.** UptimeRobot pings cannot guarantee the instance never
sleeps, continuous pinging burns into your 750 instance-hours/month (a 24/7
Free instance ≈ 730 h, so an always-warm service uses essentially the whole
monthly budget), and Render can still restart the process whenever it wants.
Keep the client-side reconnect UX regardless.

---

## 5. Production checklist

- [ ] **Render Live**, `/health` returns 200 JSON.
- [ ] **Vercel deployed** from `web/`, all five pages load directly.
- [ ] `VITE_SERVER_URL` is `wss://…` (never `ws://`) — browsers block mixed
      content, and this fails only after deploy.
- [ ] `ALLOWED_ORIGINS` contains the exact Vercel origin(s); `NODE_ENV=production`
      (otherwise Origin validation is permissive).
- [ ] `CONTROLLER_ORIGIN` set, so laptops that send no Origin header still get a
      valid QR link.
- [ ] QR pairing works from a phone on mobile data (not just LAN).
- [ ] **Cold start accepted:** the first connect after ~15 min idle takes up to
      ~1 min. Nothing to fix — it is the Free tier.
- [ ] **Restart = fresh state.** Rooms, pairing and resume tokens live in
      process memory only; nothing is written to the ephemeral disk. After any
      Render restart, in-flight matches end and clients show the `sessionEnded`
      / rejoin flow. Test this once with *Manual Deploy* or *Restart*.
- [ ] **Single instance.** No shared state between instances — never scale past
      1 on the Free plan (matches would desync).
- [ ] Reconnect UX verified on a real phone: background the tab, kill it, reopen.
- [ ] CI is green on `main` (`.github/workflows/ci.yml`: install → typecheck →
      test → web build). Nothing deploys from CI — Render and Vercel each deploy
      from their own connection to the repo.

---

## 6. Rebuilding the backend image locally

Optional but useful before changing anything in the server or its deps:

```bash
docker build -f server/Dockerfile -t arena-shooter-server:local .
docker run --rm -p 8080:8080 -e NODE_ENV=production \
  -e ALLOWED_ORIGINS=http://localhost:5173 arena-shooter-server:local
# then: curl http://localhost:8080/health
```

Build context is the repo root (`.dockerignore` keeps `node_modules`, `web/`,
`.git` and docs out of the upload). The server image contains no frontend code.

## 7. Rollback / redeploy

- **Vercel:** Deployments → pick the last good one → **Promote to Production**
  (instant). Remember `VITE_*` is baked per deploy.
- **Render:** Events → *Rollback* to the previous successful deploy, or
  *Manual Deploy → Deploy latest commit* to redeploy the same commit with the
  current env vars.
- **Env var changes** always need a redeploy on both platforms to take effect.

## 8. Local preview of a production-shaped setup

```bash
# terminal 1 — backend as production
cd server && NODE_ENV=production ALLOWED_ORIGINS=http://localhost:5173 bun run dev

# terminal 2 — frontend against it
cd web && VITE_SERVER_URL=ws://localhost:8080 bun run dev
```

Open two browser windows (the second in a narrow/phone-sized window) — the
lobby lets you pair a "controller" tab the same way the phone flow works.