import { Hono } from "hono";
import { z } from "zod";
import { getRepo } from "../repo";

/**
 * Care add-ons for the dashboard (family token, via /api/*):
 *   GET  /api/elders/:id/schemes            government schemes she may be entitled to (Ayushman Vay Vandana)
 *   PUT  /api/elders/:id/schemes            { status } the family records whether she has the card
 *   POST /api/elders/:id/appointments/:aid/change   { action: cancel | reschedule, preferred? } KaiseHo calls the clinic
 *   POST /api/elders/:id/appointments/:aid/ride     book a ride (her saved driver/auto) for the visit
 */
export const careApi = new Hono();

const elderOr404 = async (id: string) => getRepo().getElder(id);

careApi.get("/elders/:id/schemes", async (c) => {
  const e = await elderOr404(c.req.param("id"));
  if (!e) return c.json({ error: "not found" }, 404);
  const { vayVandanaStatus } = await import("../packs/kaiseho/schemes");
  return c.json({ vayVandana: vayVandanaStatus(e) });
});

careApi.put("/elders/:id/schemes", async (c) => {
  const e = await elderOr404(c.req.param("id"));
  if (!e) return c.json({ error: "not found" }, 404);
  const b = z.object({ status: z.enum(["has_card", "no_card", "unsure", "not_interested", "other_scheme"]) }).parse(await c.req.json());
  const { setVayVandana } = await import("../packs/kaiseho/schemes");
  return c.json({ vayVandana: await setVayVandana(e, b.status, "family") });
});

careApi.post("/elders/:id/appointments/:aid/change", async (c) => {
  const e = await elderOr404(c.req.param("id"));
  if (!e) return c.json({ error: "not found" }, 404);
  const b = z.object({ action: z.enum(["cancel", "reschedule"]), preferred: z.string().min(3).max(80).optional(), reason: z.string().max(120).optional() }).parse(await c.req.json());
  const { changeAppointment } = await import("../packs/kaiseho/clinic");
  try {
    return c.json({ appointment: await changeAppointment(e, c.req.param("aid"), { ...b, requestedBy: "family:dashboard" }) });
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }
});

careApi.post("/elders/:id/appointments/:aid/ride", async (c) => {
  const e = await elderOr404(c.req.param("id"));
  if (!e) return c.json({ error: "not found" }, 404);
  const { bookRide } = await import("../packs/kaiseho/clinic");
  try {
    return c.json(await bookRide(e, c.req.param("aid"), "the family"));
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }
});

/** GET /api/elders/:id/appointments/:aid/ride-links: Uber / Ola / map links for the visit (pickup = her home, drop = the clinic). */
careApi.get("/elders/:id/appointments/:aid/ride-links", async (c) => {
  const e = await elderOr404(c.req.param("id"));
  if (!e) return c.json({ error: "not found" }, 404);
  const a = await getRepo().getAppointment(e.elderId, c.req.param("aid"));
  if (!a) return c.json({ error: "not found" }, 404);
  const { rideLinks } = await import("../packs/kaiseho/rides");
  const links = await rideLinks(e, a);
  return links ? c.json(links) : c.json({ error: "her home location or the clinic isn't saved yet" }, 404);
});

/** GET /api/elders/:id/suggestions: "KaiseHo suggests" (ranked next best actions with the reason). */
careApi.get("/elders/:id/suggestions", async (c) => {
  const e = await elderOr404(c.req.param("id"));
  if (!e) return c.json({ error: "not found" }, 404);
  const { suggestionsFor } = await import("../packs/kaiseho/suggestions");
  return c.json({ suggestions: await suggestionsFor(e) });
});

/** POST /api/elders/:id/suggestions/:sid/run: do it (through the normal family tool and approval rules). */
careApi.post("/elders/:id/suggestions/:sid/run", async (c) => {
  const e = await elderOr404(c.req.param("id"));
  if (!e) return c.json({ error: "not found" }, 404);
  const { runSuggestion } = await import("../packs/kaiseho/suggestions");
  // The dashboard is the family's shared screen: actions run as the primary contact.
  const primary = (await getRepo().listMembers(e.familyId)).find((m) => m.role === "primary");
  const r = await runSuggestion(e, c.req.param("sid"), `family:${primary?.memberId ?? "dashboard"}`);
  return c.json(r, r.ok ? 200 : 400);
});

/** GET /api/elders/:id/nearby: nearest hospitals and pharmacies (OpenStreetMap) for emergencies. */
careApi.get("/elders/:id/nearby", async (c) => {
  const e = await elderOr404(c.req.param("id"));
  if (!e) return c.json({ error: "not found" }, 404);
  const { nearbyHelp } = await import("../packs/kaiseho/nearby");
  const h = await nearbyHelp(e);
  return h ? c.json(h) : c.json({ error: "her home location isn't saved, or the map service is busy" }, 404);
});

/** GET /api/elders/:id/scam-radar: scam patterns going around her city (other KaiseHo parents) or India. */
careApi.get("/elders/:id/scam-radar", async (c) => {
  const e = await elderOr404(c.req.param("id"));
  if (!e) return c.json({ error: "not found" }, 404);
  return c.json(await (await import("../packs/kaiseho/scamRadar")).radarFor(e));
});

/** Hospital mode: GET status; POST { action: "start", hospital, reason? } or { action: "end" }. */
careApi.get("/elders/:id/admission", async (c) => {
  const e = await elderOr404(c.req.param("id"));
  if (!e) return c.json({ error: "not found" }, 404);
  return c.json({ admission: e.admission ?? null });
});
careApi.post("/elders/:id/admission", async (c) => {
  const e = await elderOr404(c.req.param("id"));
  if (!e) return c.json({ error: "not found" }, 404);
  const b = z.object({ action: z.enum(["start", "end"]), hospital: z.string().min(2).max(80).optional(), reason: z.string().max(120).optional() }).parse(await c.req.json());
  const a = await import("../packs/kaiseho/admission");
  const primary = (await getRepo().listMembers(e.familyId)).find((m) => m.role === "primary")?.name ?? "The family";
  if (b.action === "start") {
    if (!b.hospital) return c.json({ error: "which hospital?" }, 400);
    return c.json({ admission: (await a.startAdmission(e, { hospital: b.hospital, reason: b.reason, byName: primary })).admission });
  }
  return c.json({ admission: (await a.endAdmission(e, primary)).admission });
});

/** POST /api/elders/:id/podcast: make and send this week's two-voice family podcast to the children. */
careApi.post("/elders/:id/podcast", async (c) => {
  const e = await elderOr404(c.req.param("id"));
  if (!e) return c.json({ error: "not found" }, 404);
  const { sendPodcast } = await import("../packs/kaiseho/podcast");
  return c.json(await sendPodcast(e));
});
