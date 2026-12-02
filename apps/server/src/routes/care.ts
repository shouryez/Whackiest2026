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
