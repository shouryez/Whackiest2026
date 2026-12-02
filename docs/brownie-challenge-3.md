# Brownie Challenge 3: Observability Dashboard

**Live monitor (no login needed):** https://api.52-184-102-169.sslip.io/monitor
It is also linked from the KaiseHo dashboard sidebar ("Monitor", under Behind the scenes).

## What it shows (all from real requests, nothing simulated)

| Requirement | On the page |
|---|---|
| Request traffic | Requests per minute (last 60 s), plus a 30-minute bar chart |
| Error monitoring | Failed requests (HTTP 4xx/5xx) and error rate, last 5 min; errors in red on the chart |
| Latency | Average **and P95** response time, last 5 min, plus a 30-minute line chart |
| Active users / devices | Distinct clients seen in the last 5 min, split by source (website, voice agent, Claude MCP, Telegram, watch, phone calls) |

Also: a live request log (time, route, status, ms, source) and the busiest routes with their avg and P95.
The page refreshes every 2 seconds. Background polling from open dashboards is hidden by default (tick "include background polling" to see it).

## How it works

- `apps/server/src/engine/metrics.ts`: a Hono middleware registered before every route times each request and records method, route (ids replaced by `:id`), status, duration, source and an anonymous client id (a hash of IP + browser, never stored raw). The last hour is kept in memory.
- `apps/server/src/routes/monitor.ts`: `GET /monitor/data` computes the numbers; `GET /monitor` is the page.
- No request bodies, tokens or personal data are recorded, so the page can be public.
- Tests: `apps/server/test/metrics.test.ts`.

## Five actions for the judge

Open the monitor in one tab and https://kaiseho.52-184-102-169.sslip.io in another (login: the team will share it).

1. Open **Health**: several `GET /api/elders/:id/...` rows appear.
2. Ask the **"Ask about Amma"** chatbot a question: `POST /api/elders/:id/chat`, visibly slower (it calls an AI model), so the P95 rises.
3. Open **People**: `GET /api/elders/:id/people`.
4. Switch to **Appa** at the top: a burst of requests for the other parent.
5. Open a page that doesn't exist, e.g. https://api.52-184-102-169.sslip.io/api/elders/nobody/status: a red 4xx row, and the error count and rate go up.
