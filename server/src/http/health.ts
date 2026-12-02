/**
 * Lightweight health endpoint for Render health checks + optional UptimeRobot
 * keep-warm. MUST be cheap and side-effect free — do NOT create rooms or touch
 * game state here (see ARCHITECTURE §8).
 */
export function healthResponse(): Response {
  return Response.json(
    { ok: true, service: 'arena-shooter-server', time: Date.now() },
    { status: 200 },
  );
}
