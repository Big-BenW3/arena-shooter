# Arena Shooter

Browser-based real-time 3D multiplayer arena shooter. Laptop = game view, phone = controller. No accounts, no downloads, no gamepads. First-person, toy-like art direction.

**Read [`ARCHITECTURE.md`](./ARCHITECTURE.md) first** — it explains the three runtimes, the Vercel/Render split, the netcode model, and the full file map.

## Layout

```
packages/shared  @arena/shared — wire protocol + types (imported by both sides)
server/          Bun authoritative backend   -> deploys to RENDER
web/             static frontend (all pages)  -> deploys to VERCEL
```

## Prerequisites

- [Bun](https://bun.sh) ≥ 1.1 (server runtime, package manager, dev tooling)
- A modern browser; a phone + laptop on the same or different networks for real testing

> Bun runs the **server** and the dev tooling. The browser clients run ordinary browser JS compiled from TS — Bun does not run inside the phone or laptop browser.

## Install

```bash
bun install          # installs all workspaces
```

## Develop

```bash
# terminal 1 — backend (Render target)
cd server && bun run dev          # Bun.serve on :8080, /health + WS

# terminal 2 — frontend (Vercel target)
cd web && bun run dev             # Vite dev server, all pages
```

Point the frontend at the backend with `web/.env`:
```
VITE_SERVER_URL=ws://localhost:8080
```

Open the laptop client at the Vite URL; create a room; click **Connect Controller**; scan the QR with your phone (both devices must be able to reach the backend — use your LAN IP, a tunnel, or the deployed URL when testing across networks).

## Build

```bash
cd web && bun run build           # -> web/dist (static, for Vercel)
cd server && bun run build        # typecheck / bundle (runs directly under Bun)
```

## Deploy

**Frontend → Vercel** — import the repo, **Root Directory = `web/`**, framework Vite.
`web/vercel.json` already matches (`bun run build` → `dist`, `bun install`,
`cleanUrls`). Set the build-time env `VITE_SERVER_URL` to the **`wss://` Render
URL**. Multi-page build: `/`, `/lobby`, `/game`, `/practice` and
`/controller.html?token=…` are all directly reachable — no SPA rewrites.

**Backend → Render** — one Bun Web Service: runtime Docker, Dockerfile
`server/Dockerfile`, **build context = repo root** (the Dockerfile needs the root
`package.json`, `bun.lock` and the workspace manifests), health check `/health`.
`server/render.yaml` describes the service and its env; the defaults equal
`server/src/config.ts`. Render injects `PORT` — don't set it. You must set
`ALLOWED_ORIGINS` and `CONTROLLER_ORIGIN` to your Vercel URL(s) after the
frontend exists, then redeploy.

**Click-by-click instructions, the two-way env wiring (frontend URL ↔ backend
origin), local image builds and the pre-launch checklist: [`docs/DEPLOY.md`](./docs/DEPLOY.md).**

Render Free realities (cold start ~1 min after ~15 min idle, 750 h/month,
ephemeral disk, single instance, may restart anytime — all rooms/sessions are
in memory) and the optional UptimeRobot keep-warm: `ARCHITECTURE.md §8`.

## Status

This is an **architecture scaffold**: the structure, the wire protocol, and the core module skeletons are in place with documented `TODO`s marking the gameplay/rendering work. It is a foundation to build on, not a finished game.
