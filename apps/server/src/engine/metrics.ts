import { createHash } from "node:crypto";
import type { Context, Next } from "hono";

/**
 * Observability (Brownie Challenge 3): every real HTTP request is timed and counted here. Nothing is
 * simulated or entered by hand. Kept in memory for the last hour (bounded), so it costs almost nothing.
 *
 * What's recorded per request: time, method, route (ids replaced by ":id"), status, duration, which part of
 * KaiseHo it came from (website, phone agent, Telegram, watch, Claude…) and an anonymous client id
 * (a hash of IP + browser, never stored raw). No request bodies, tokens or personal data.
 */

export type Source = "website" | "voice agent" | "phone agents" | "Claude (MCP)" | "Telegram" | "watch" | "phone calls" | "health card" | "monitor" | "background" | "other";
export interface Sample { ts: number; method: string; route: string; status: number; ms: number; source: Source; client: string }

const WINDOW_MS = 60 * 60_000;
const ACTIVE_NOW_MS = 30_000;
const MAX = 50_000;
const samples: Sample[] = [];

/** Ids and tokens in paths become ":id", so routes group properly. */
export function normalizePath(path: string): string {
  return path.split("?")[0].split("/").map((seg) => (
    /^(eld|call|alr|err|msg|hck|rem|cb|vit|apt|appt|vnd|ven|br|brg|mem|bill|plan|need|svc|lab|cns|gam|sty|ask|nud|aut|wv)_[\w-]+$/i.test(seg)
    || /^\d+$/.test(seg) || /^[0-9a-f-]{16,}$/i.test(seg) || (seg.length > 24 && /^[\w-]+$/.test(seg)) ? ":id" : seg
  )).join("/") || "/";
}

export function sourceOf(path: string): Source {
  if (path.startsWith("/monitor") || path === "/favicon.ico") return "monitor"; // the watcher itself and browser icon requests
  if (path.startsWith("/api/live/events") || path.startsWith("/api/live/stream")) return "background";
  if (path.startsWith("/api/")) return "website";
  if (path.startsWith("/mcp/agent")) return "voice agent";
  if (path.startsWith("/mcp/clinic") || path.startsWith("/mcp/errand")) return "phone agents";
  if (path.startsWith("/mcp/family")) return "Claude (MCP)";
  if (path.startsWith("/webhooks/telegram")) return "Telegram";
  if (path.startsWith("/webhooks/health")) return "watch";
  if (path.startsWith("/webhooks/elevenlabs") || path.startsWith("/twilio")) return "phone calls";
  if (path.startsWith("/card")) return "health card";
  return "other";
}

export function record(s: Sample): void {
  samples.push(s);
  const cutoff = s.ts - WINDOW_MS;
  while (samples.length && (samples[0].ts < cutoff || samples.length > MAX)) samples.shift();
}

/** Hono middleware: time every request (registered before all routes). */
export async function metricsMiddleware(c: Context, next: Next): Promise<void> {
  const start = performance.now();
  let status = 500;
  try {
    await next();
    status = c.res.status;
  } finally {
    const path = new URL(c.req.url).pathname;
    const ip = (c.req.header("x-forwarded-for") ?? "").split(",")[0].trim() || "local";
    const client = createHash("sha256").update(`${ip}|${c.req.header("user-agent") ?? ""}`).digest("hex").slice(0, 10);
    record({ ts: Date.now(), method: c.req.method, route: normalizePath(path), status, ms: Math.round((performance.now() - start) * 10) / 10, source: sourceOf(path), client });
  }
}

const pct = (xs: number[], p: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};
const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);
const failed = (s: Sample) => s.status >= 400;

/** Everything the Monitor page shows. Background polling and the monitor itself are left out unless asked. */
export function snapshot(opts: { includeBackground?: boolean; now?: number } = {}) {
  const now = opts.now ?? Date.now();
  const all = samples.filter((s) => s.source !== "monitor");
  const use = opts.includeBackground ? all : all.filter((s) => s.source !== "background");
  const lastMin = use.filter((s) => s.ts > now - 60_000);
  const last5 = use.filter((s) => s.ts > now - 5 * 60_000);
  const minuteStart = Math.floor(now / 60_000) * 60_000;
  const series = Array.from({ length: 30 }, (_, i) => {
    const from = minuteStart - (29 - i) * 60_000, to = from + 60_000;
    const m = use.filter((s) => s.ts >= from && s.ts < to);
    return { t: from, requests: m.length, errors: m.filter(failed).length, avgMs: avg(m.map((s) => s.ms)), p95Ms: pct(m.map((s) => s.ms), 95) };
  });
  // Active right now = talked to the server in the last 30 s. Every open dashboard tab checks in every
  // couple of seconds (live/events), so an open tab counts as an active website user.
  const clientsIn = (ms: number) => new Set(all.filter((s) => s.ts > now - ms).map((s) => `${s.source === "background" ? "website" : s.source}|${s.client}`));
  const activeClients = clientsIn(ACTIVE_NOW_MS);
  const bySource: Record<string, number> = {};
  for (const k of activeClients) { const src = k.split("|")[0]; bySource[src] = (bySource[src] ?? 0) + 1; }
  const activeSeries = Array.from({ length: 30 }, (_, i) => {
    const from = minuteStart - (29 - i) * 60_000, to = from + 60_000;
    return new Set(all.filter((s) => s.ts >= from && s.ts < to).map((s) => `${s.source === "background" ? "website" : s.source}|${s.client}`)).size;
  });
  const routes = new Map<string, number[]>();
  for (const s of last5) { const k = `${s.method} ${s.route}`; routes.set(k, [...(routes.get(k) ?? []), s.ms]); }
  return {
    now,
    requestsPerMin: lastMin.length,
    errorsLastMin: lastMin.filter(failed).length,
    errorRate5m: last5.length ? Math.round((last5.filter(failed).length / last5.length) * 1000) / 10 : 0,
    failed5m: last5.filter(failed).length,
    requests5m: last5.length,
    avgMs5m: avg(last5.map((s) => s.ms)),
    p95Ms5m: pct(last5.map((s) => s.ms), 95),
    activeUsers: activeClients.size,
    activeWindowSec: ACTIVE_NOW_MS / 1000,
    active5m: clientsIn(5 * 60_000).size,
    activeBySource: bySource,
    activeSeries,
    backgroundPerMin: all.filter((s) => s.source === "background" && s.ts > now - 60_000).length,
    series,
    topRoutes: [...routes.entries()].map(([route, ms]) => ({ route, count: ms.length, avgMs: avg(ms), p95Ms: pct(ms, 95) })).sort((a, b) => b.count - a.count).slice(0, 8),
    recent: use.slice(-40).reverse().map((s) => ({ ts: s.ts, method: s.method, route: s.route, status: s.status, ms: s.ms, source: s.source })),
    totalSinceStart: samples.length,
  };
}

/** Tests only. */
export function resetMetrics(): void { samples.length = 0; }
