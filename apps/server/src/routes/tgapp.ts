import { createHmac, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { env } from "../env";
import { getRepo } from "../repo";

/**
 * Telegram Mini App (/tg/app): the bot's menu button opens KaiseHo inside Telegram: her day, what
 * KaiseHo suggests (one tap to do it), and recent alerts. No password: every request carries
 * Telegram's signed initData, verified with the bot token (core.telegram.org/bots/webapps
 * "Validating data received via the Mini App"), and maps to the family member linked to that chat.
 */
export const tgAppRoutes = new Hono();

/** Verify Telegram WebApp initData; returns the Telegram user id or null. */
export function verifyInitData(initData: string, botToken: string, maxAgeSec = 24 * 3600, now = Date.now()): { userId: string; name: string } | null {
  if (!initData || !botToken) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const check = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const calc = createHmac("sha256", secret).update(check).digest("hex");
  if (calc.length !== hash.length || !timingSafeEqual(Buffer.from(calc), Buffer.from(hash))) return null;
  const authDate = Number(params.get("auth_date") ?? 0);
  if (!authDate || now / 1000 - authDate > maxAgeSec) return null;
  try {
    const user = JSON.parse(params.get("user") ?? "{}") as { id?: number; first_name?: string };
    return user.id ? { userId: String(user.id), name: user.first_name ?? "" } : null;
  } catch { return null; }
}

async function memberFor(c: { req: { header: (k: string) => string | undefined } }) {
  const who = verifyInitData(c.req.header("x-telegram-init-data") ?? "", env.TELEGRAM_BOT_TOKEN ?? "");
  if (!who) return null;
  const repo = getRepo();
  for (const familyId of new Set((await repo.listAllElders()).map((e) => e.familyId))) {
    const m = (await repo.listMembers(familyId)).find((x) => x.telegramChatId === who.userId);
    if (m) return { member: m, familyId };
  }
  // The demo chat stands in for the primary child (same rule as alerts).
  if (env.TELEGRAM_DEMO_CHAT_ID && env.TELEGRAM_DEMO_CHAT_ID === who.userId) {
    const { DEMO } = await import("../packs/kaiseho/seed");
    const m = (await repo.listMembers(DEMO.familyId)).find((x) => x.role === "primary");
    if (m) return { member: m, familyId: DEMO.familyId };
  }
  return null;
}

tgAppRoutes.get("/data", async (c) => {
  const who = await memberFor(c);
  if (!who) return c.json({ error: "not linked" }, 401);
  const repo = getRepo();
  const elders = await repo.listEldersByFamily(who.familyId);
  const { todayView } = await import("../packs/kaiseho/views");
  const { suggestionsFor } = await import("../packs/kaiseho/suggestions");
  const alerts = (await repo.listAlerts(who.familyId)).filter((a) => a.severity !== "info").slice(0, 5);
  const parents = await Promise.all(elders.filter((e) => e.status !== "stopped").map(async (e) => {
    const t = await todayView(e);
    return { elderId: e.elderId, name: e.preferredName, today: { mood: t.wellbeing?.mood ?? null, meds: t.meds.map((m) => ({ name: m.name, slot: m.slot, status: m.status })) }, suggestions: (await suggestionsFor(e)).slice(0, 4) };
  }));
  return c.json({ me: who.member.name, parents, alerts: alerts.map((a) => ({ title: a.title, severity: a.severity, at: a.createdAt, status: a.status })), dashboard: env.DASHBOARD_URL });
});

tgAppRoutes.post("/suggest/:elderId/:sid", async (c) => {
  const who = await memberFor(c);
  if (!who) return c.json({ error: "not linked" }, 401);
  const elder = await getRepo().getElder(c.req.param("elderId"));
  if (!elder || elder.familyId !== who.familyId) return c.json({ error: "not found" }, 404);
  const { runSuggestion } = await import("../packs/kaiseho/suggestions");
  return c.json(await runSuggestion(elder, c.req.param("sid"), `family:${who.member.memberId}`));
});

tgAppRoutes.get("/", (c) => c.html(PAGE));

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>KaiseHo</title><script src="https://telegram.org/js/telegram-web-app.js"></script>
<style>
:root{--bg:var(--tg-theme-bg-color,#fff);--fg:var(--tg-theme-text-color,#1c2430);--mut:var(--tg-theme-hint-color,#6b7380);--card:var(--tg-theme-secondary-bg-color,#f4f1ec);--btn:var(--tg-theme-button-color,#f2671f);--btnt:var(--tg-theme-button-text-color,#fff)}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
.w{padding:14px 14px 40px}h1{font-size:20px;margin:0 0 2px}.m{color:var(--mut);font-size:13px}
.card{background:var(--card);border-radius:16px;padding:12px 14px;margin-top:12px}.k{font-size:12px;color:var(--mut);font-weight:600;text-transform:uppercase;letter-spacing:.04em}
.row{display:flex;justify-content:space-between;gap:8px;padding:4px 0;font-size:14px}.ok{color:#1f9d55}.bad{color:#d64545}
.sg{padding:10px 0;border-top:1px solid #8882}.sg:first-of-type{border-top:0}.sg b{display:block;font-size:14px}.sg p{margin:3px 0 8px;color:var(--mut);font-size:13px}
button,.a{border:0;border-radius:99px;background:var(--btn);color:var(--btnt);font:600 13px system-ui;padding:7px 12px;cursor:pointer;text-decoration:none;display:inline-block}
.done{color:#1f9d55;font-weight:600;font-size:13px}
</style></head><body><div class="w"><h1 id="h">KaiseHo</h1><div class="m" id="sub">Loading…</div><div id="out"></div></div>
<script>
var tg=window.Telegram&&window.Telegram.WebApp;if(tg){tg.ready();tg.expand()}
var init=tg?tg.initData:"";
function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;"}[c]})}
function api(path,opt){opt=opt||{};opt.headers={"x-telegram-init-data":init,"content-type":"application/json"};return fetch("/tg/app"+path,opt).then(function(r){return r.json()})}
function render(d){
 if(d.error){document.getElementById("sub").textContent="This Telegram account isn't linked to a family yet. Open the KaiseHo dashboard → Family → Link Telegram.";return}
 document.getElementById("h").textContent="Hi "+d.me;document.getElementById("sub").textContent="Your parents today, and what KaiseHo suggests.";
 var html="";
 d.parents.forEach(function(p){
  var meds=p.today.meds.map(function(m){return '<div class="row"><span>'+esc(m.name)+' · '+esc(m.slot)+'</span><span class="'+(m.status==="taken"?"ok":m.status==="missed"?"bad":"")+'">'+esc(m.status)+'</span></div>'}).join("")||'<div class="m">No medicines today.</div>';
  html+='<div class="card"><div class="k">'+esc(p.name)+' today</div>'+(p.today.mood?'<div class="row"><span>Mood</span><span>'+p.today.mood+'/5</span></div>':"")+meds+'</div>';
  if(p.suggestions.length){html+='<div class="card"><div class="k">KaiseHo suggests</div>'+p.suggestions.map(function(s){
   var act=s.action?(s.action.url?'<a class="a" href="'+esc(s.action.url)+'" target="_blank">'+esc(s.action.label)+'</a>':'<button data-e="'+esc(p.elderId)+'" data-s="'+esc(s.id)+'">'+esc(s.action.label)+'</button>'):"";
   return '<div class="sg"><b>'+esc(s.title)+'</b><p>'+esc(s.why)+'</p>'+act+'</div>'}).join("")+'</div>'}
 });
 if(d.alerts.length)html+='<div class="card"><div class="k">Recent alerts</div>'+d.alerts.map(function(a){return '<div class="row"><span>'+esc(a.title)+'</span><span class="m">'+new Date(a.at).toLocaleDateString("en-IN",{day:"numeric",month:"short"})+'</span></div>'}).join("")+'</div>';
 html+='<div class="card"><a class="a" href="'+esc(d.dashboard)+'" target="_blank">Open the full dashboard</a></div>';
 document.getElementById("out").innerHTML=html;
 document.querySelectorAll("button[data-s]").forEach(function(b){b.onclick=function(){b.disabled=true;b.textContent="Working…";
  api("/suggest/"+b.getAttribute("data-e")+"/"+b.getAttribute("data-s"),{method:"POST"}).then(function(r){var s=document.createElement("span");s.className="done";s.textContent=r.ok?"✓ Done":"⚠ "+(r.error||"Couldn't do it");b.replaceWith(s);if(tg&&tg.HapticFeedback)tg.HapticFeedback.notificationOccurred(r.ok?"success":"error")})}})
}
api("/data").then(render).catch(function(){document.getElementById("sub").textContent="Couldn't reach KaiseHo. Try again in a moment."});
</script></body></html>`;
