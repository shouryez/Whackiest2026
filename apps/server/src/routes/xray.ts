import { Hono } from "hono";
import { env } from "../env";
import { getRepo } from "../repo";

/**
 * Call X-ray (family token, via /api/*):
 *   GET /api/elders/:id/context-xray      what the agent is told before saying hello, as readable cards
 *   GET /api/elders/:id/traces            recorded calls and emergencies (for replay)
 *   GET /api/elders/:id/traces/:traceId   one trace, step by step
 */
export const xrayApi = new Hono();

const SECTIONS: { title: string; icon: string; keys: [string, string][] }[] = [
  { title: "Who she is today", icon: "user", keys: [["preferred_name", "Name"], ["language", "Starts in"], ["gender_note", "How to address"], ["voice_style", "Call style she chose"], ["local_time", "Her time"], ["last_call_summary", "Last call"]] },
  { title: "Health", icon: "heart", keys: [["meds_today", "Medicines due"], ["vitals_note", "Readings"], ["health_check_note", "Check first"], ["watch_note", "From her watch"], ["follow_ups", "Follow up"], ["fasting_note", "Fasting"], ["lab_note", "Lab visit"]] },
  { title: "Her life", icon: "people", keys: [["people_note", "People"], ["family_messages", "Messages to deliver"], ["occasions", "Occasions"], ["story_prompt", "Story question"], ["today_topics", "Topics"]] },
  { title: "Things to get done", icon: "list", keys: [["needs_update", "Household list"], ["errands_note", "Errands"], ["appointment_note", "Appointments"], ["bills_note", "Bills"], ["pension_note", "Pension"], ["scheme_note", "Schemes"], ["family_plans_note", "Family plans"], ["household_note", "Help at home"]] },
  { title: "Safety & privacy", icon: "shield", keys: [["privacy_note", "Privacy"], ["family_availability", "Who's free"], ["advisory_note", "Today's advice"], ["weather_note", "Weather"], ["agent_team", "Team on standby"]] },
];

const empty = (v: string | undefined) => !v || v === "none" || v === "[]" || v === "{}";

xrayApi.get("/elders/:id/context-xray", async (c) => {
  const elder = await getRepo().getElder(c.req.param("id"));
  if (!elder) return c.json({ error: "not found" }, 404);
  const { buildContext } = await import("../packs/kaiseho/context");
  const vars = await buildContext(elder, "daily", "xray_preview");
  const sections = SECTIONS.map((s) => ({
    title: s.title, icon: s.icon,
    items: s.keys.filter(([k]) => !empty(vars[k])).map(([k, label]) => {
      let value = vars[k];
      if (k === "family_messages") { try { value = (JSON.parse(value) as { from: string; text: string }[]).map((m) => `${m.from}: “${m.text}”`).join(" · "); } catch { /* keep */ } }
      return { key: k, label, value: value.slice(0, 600) };
    }),
  })).filter((s) => s.items.length);
  return c.json({ greeting: vars.greeting, sections, variables: Object.keys(vars).length, filled: Object.values(vars).filter((v) => !empty(v)).length });
});

xrayApi.get("/elders/:id/traces", async (c) => {
  const traces = await getRepo().listTraces(c.req.param("id"));
  return c.json({ traces: traces.slice(0, 30).map((t) => ({ traceId: t.traceId, kind: t.kind, title: t.title, startedAt: t.startedAt, endedAt: t.endedAt ?? null, steps: t.steps.length })) });
});

xrayApi.get("/elders/:id/traces/:traceId", async (c) => {
  const t = await getRepo().getTrace(c.req.param("id"), c.req.param("traceId"));
  return t ? c.json(t) : c.json({ error: "not found" }, 404);
});

// Stage demos (simulated calls only; never dial a real phone): POST /api/demo/cascade, /api/demo/day { elderId? }
for (const [path, kind] of [["/demo/cascade", "cascade"], ["/demo/day", "day"], ["/demo/drill", "drill"]] as const) {
  xrayApi.post(path, async (c) => {
    if (!env.DEMO_MODE) return c.json({ error: "demo mode off" }, 403);
    const b = (await c.req.json().catch(() => ({}))) as { elderId?: string; pauseMs?: number };
    const repo = getRepo();
    const elder = (b.elderId ? await repo.getElder(b.elderId) : undefined) ?? (await repo.getElder("eld_lakshmi"));
    if (!elder) return c.json({ error: "not found" }, 404);
    const demo = await import("../packs/kaiseho/demoDay");
    try {
      const pauseMs = typeof b.pauseMs === "number" ? Math.max(50, Math.min(4000, b.pauseMs)) : undefined;
      return c.json({ ok: true, ...(kind === "cascade" ? await demo.playCascade(elder, { pauseMs }) : kind === "day" ? await demo.playDay(elder, { pauseMs }) : await demo.playEmergencyDrill(elder, { pauseMs })) });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 409);
    }
  });
}
