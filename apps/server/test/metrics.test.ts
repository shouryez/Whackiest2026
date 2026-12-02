import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import { metricsMiddleware, normalizePath, resetMetrics, snapshot, sourceOf } from "../src/engine/metrics";

const app = new Hono();
app.use("*", metricsMiddleware);
app.get("/api/elders/:id/status", (c) => c.json({ ok: true }));
app.get("/api/slow", async (c) => { await new Promise((r) => setTimeout(r, 30)); return c.json({ ok: true }); });
app.get("/api/boom", () => { throw new Error("boom"); });
app.get("/monitor/data", (c) => c.json(snapshot()));

describe("observability metrics", () => {
  beforeEach(() => resetMetrics());

  it("counts real requests, errors, latency and active clients", async () => {
    for (let i = 0; i < 3; i++) await app.request("/api/elders/eld_lakshmi/status", { headers: { "user-agent": "judge-browser" } });
    await app.request("/api/slow", { headers: { "user-agent": "judge-browser" } });
    await app.request("/api/nope", { headers: { "user-agent": "phone" } });
    await app.request("/api/boom");
    const s = snapshot();
    expect(s.requestsPerMin).toBe(6);
    expect(s.failed5m).toBe(2); // 404 + 500
    expect(s.errorRate5m).toBeCloseTo(33.3, 1);
    expect(s.p95Ms5m!).toBeGreaterThanOrEqual(25);
    expect(s.activeUsers).toBe(3);
    // 30 s later nobody is active "right now", but they still count for the last 5 minutes.
    const later = snapshot({ now: Date.now() + 31_000 });
    expect(later.activeUsers).toBe(0);
    expect(later.active5m).toBe(3);
    expect(s.topRoutes[0]).toMatchObject({ route: "GET /api/elders/:id/status", count: 3 });
    expect(s.recent[0]).toMatchObject({ route: "/api/boom", status: 500 });
  });

  it("does not count the monitor watching itself", async () => {
    await app.request("/monitor/data");
    await app.request("/monitor/data");
    expect(snapshot().requests5m).toBe(0);
  });

  it("groups ids and labels where traffic came from", () => {
    expect(normalizePath("/api/elders/eld_b6c2bfa0ca/calls/call_123abc")).toBe("/api/elders/:id/calls/:id");
    expect(sourceOf("/mcp/family")).toBe("Claude (MCP)");
    expect(sourceOf("/webhooks/telegram/x")).toBe("Telegram");
    expect(sourceOf("/webhooks/health")).toBe("watch");
  });
});
