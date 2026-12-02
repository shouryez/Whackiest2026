import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { writeAudit } from "../control/audit";
import { getRepo } from "../repo";

/**
 * The family door's "more than tools" layer:
 *  - Resources: each parent's day, doctor brief, suggestions and people, readable by any MCP client
 *    (Claude can attach them as context without calling tools).
 *  - Prompts: ready-made workflows ("Weekly family review", "Prepare for the doctor visit",
 *    "Plan the week", "What should we do for her?") that chain the tools, and other connectors
 *    (calendar, email) when the user has them, always asking before anything that phones someone.
 *  - An MCP App: show_trends_chart returns her last two weeks AND a small interactive chart that
 *    MCP-Apps-capable hosts render inside the chat (others just show the text summary).
 * Everything stays scoped to the token's family and respects her privacy choices.
 */
export interface Principal { familyId: string; memberId: string; actor?: string }

const CHART_URI = "ui://kaiseho/trends-chart.html";

async function eldersOf(familyId: string) { return getRepo().listEldersByFamily(familyId); }
async function elderIn(familyId: string, elderId: string) {
  const e = await getRepo().getElder(elderId);
  if (!e || e.familyId !== familyId) throw new Error("not in your family");
  return e;
}
const md = (title: string, obj: unknown) => `# ${title}\n\n\`\`\`json\n${JSON.stringify(obj, null, 2)}\n\`\`\``;

export function registerFamilyExtras(server: McpServer, who: Principal): void {
  // ------------------------------------------------------------ resources
  const kinds: [string, string, (elderId: string) => Promise<string>][] = [
    ["today", "Her day today: calls, medicines, wellbeing, open alerts", async (id) => {
      const e = await elderIn(who.familyId, id);
      const { todayView } = await import("../packs/kaiseho/views");
      return md(`${e.preferredName}: today`, await todayView(e));
    }],
    ["doctor-brief", "One-page brief for her next doctor visit", async (id) => {
      const e = await elderIn(who.familyId, id);
      const { doctorBrief } = await import("../packs/kaiseho/health");
      return md(`${e.preferredName}: doctor brief`, await doctorBrief(e));
    }],
    ["suggestions", "KaiseHo's suggested next actions, with reasons", async (id) => {
      const e = await elderIn(who.familyId, id);
      const { suggestionsFor } = await import("../packs/kaiseho/suggestions");
      return md(`${e.preferredName}: suggestions`, await suggestionsFor(e));
    }],
    ["people", "The people she talks about and her circle trend", async (id) => {
      const e = await elderIn(who.familyId, id);
      const { peopleView } = await import("../packs/kaiseho/people");
      return md(`${e.preferredName}: people`, await peopleView(e));
    }],
  ];
  for (const [kind, description, read] of kinds) {
    server.registerResource(
      `parent-${kind}`,
      new ResourceTemplate(`kaiseho://{elderId}/${kind}`, {
        list: async () => ({ resources: (await eldersOf(who.familyId)).map((e) => ({ uri: `kaiseho://${e.elderId}/${kind}`, name: `${e.preferredName}: ${kind.replace("-", " ")}`, mimeType: "text/markdown" })) }),
      }),
      { title: `Parent ${kind.replace("-", " ")}`, description, mimeType: "text/markdown" },
      async (uri, vars) => {
        const text = await read(String(vars.elderId));
        await writeAudit({ elderId: String(vars.elderId), actor: who.actor ?? `family:${who.memberId}`, tool: `resource:${kind}`, tier: "T0", args: {}, resultSummary: `read ${kind}`, ok: true });
        return { contents: [{ uri: uri.href, mimeType: "text/markdown", text }] };
      },
    );
  }

  // ------------------------------------------------------------ the MCP App (chart in the chat)
  server.registerResource("trends-chart", CHART_URI, { title: "Her last two weeks (chart)", description: "Interactive mood / pain / sleep / medicines chart", mimeType: "text/html;profile=mcp-app" },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/html;profile=mcp-app", text: CHART_HTML }] }));

  server.registerTool("show_trends_chart", {
    title: "Show her two-week chart",
    description: "Show her last 14 days (mood, pain, sleep, medicines taken) as an interactive chart in the chat, with a one-line reading of the trend.",
    inputSchema: { elder_id: z.string().optional() },
    _meta: { ui: { resourceUri: CHART_URI }, "openai/outputTemplate": CHART_URI },
  }, async (args: { elder_id?: string }) => {
    const id = args.elder_id ?? (await eldersOf(who.familyId))[0]?.elderId;
    const e = await elderIn(who.familyId, String(id));
    const { trends } = await import("../packs/kaiseho/family");
    const days = await trends(e, 14);
    const avg = (k: "mood" | "pain" | "adherence") => { const v = days.map((d) => d[k]).filter((x): x is number => typeof x === "number"); return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null; };
    const summary = `${e.preferredName}, last 14 days: mood ${avg("mood") ?? "–"}/5 on average, pain ${avg("pain") ?? "–"}/10, medicines taken ${avg("adherence") ?? "–"}%.`;
    await writeAudit({ elderId: e.elderId, actor: who.actor ?? `family:${who.memberId}`, tool: "show_trends_chart", tier: "T0", args: {}, resultSummary: "chart shown", ok: true });
    return {
      content: [{ type: "text" as const, text: summary }],
      structuredContent: { name: e.preferredName, days: days.map((d) => ({ date: d.date, mood: d.mood, pain: d.pain, sleep: d.sleep, adherence: d.adherence })), summary },
      _meta: { ui: { resourceUri: CHART_URI } },
    };
  });

  // ------------------------------------------------------------ prompts (ready workflows)
  const name = z.string().optional().describe("Parent's name, e.g. Amma (optional if there's one parent)");
  server.registerPrompt("weekly_family_review", { title: "Weekly family review", description: "How was the week, what changed, and the 3 most useful things to do next", argsSchema: { parent: name } },
    ({ parent }) => ({ messages: [{ role: "user", content: { type: "text", text: `Do a weekly family review for ${parent ?? "my parent"} using KaiseHo. Call get_weekly_summary, show_trends_chart and get_suggestions. Then write: (1) how the week went in 3 warm sentences, (2) anything that changed (mood, pain, sleep, medicines, readings, her circle of people), (3) the 3 most useful actions with the reason for each. Offer to run any of them with run_suggestion, and ask me before running anything that phones someone.` } }] }));
  server.registerPrompt("prepare_doctor_visit", { title: "Prepare for the doctor visit", description: "Brief, questions to ask, how she gets there", argsSchema: { parent: name } },
    ({ parent }) => ({ messages: [{ role: "user", content: { type: "text", text: `Help me prepare for ${parent ?? "my parent"}'s next doctor visit with KaiseHo. Call get_appointments and get_doctor_brief (and get_vitals if useful). Give me: the appointment details (time, reach by, fee, what to bring), a short brief for the doctor, and the 5 best questions to ask. Then offer to arrange the ride (book_ride) and, if I have a calendar connector, add it to my calendar. Ask before booking anything.` } }] }));
  server.registerPrompt("plan_the_week", { title: "Plan the week", description: "Appointments, errands, bills, occasions, who does what", argsSchema: { parent: name } },
    ({ parent }) => ({ messages: [{ role: "user", content: { type: "text", text: `Plan this week for ${parent ?? "my parent"} with KaiseHo. Call get_appointments, get_errands, get_needs, get_bills, get_occasions, get_call_rota and get_suggestions. Make a day-by-day plan with who in the family does what. If I have Google Calendar or Gmail connectors, offer to put the visits in my calendar and email my siblings the plan. Ask before calling anyone or ordering anything.` } }] }));
  server.registerPrompt("what_should_we_do", { title: "What should we do for her?", description: "KaiseHo's suggestions, explained and ready to run", argsSchema: { parent: name } },
    ({ parent }) => ({ messages: [{ role: "user", content: { type: "text", text: `What should our family do for ${parent ?? "my parent"} right now? Call get_suggestions and explain the top ones in plain words, with the evidence. For each one that has an action, offer to do it via run_suggestion. Never run something that phones someone without my yes.` } }] }));
}

/** The chart app: renders from the tool result the host passes in (MCP Apps), no network access. */
const CHART_HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{margin:0;font:13px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1c2430;background:transparent}
@media (prefers-color-scheme:dark){body{color:#e8edf3}}
.wrap{padding:12px}.t{font-weight:600;font-size:14px}.s{color:#6b7380;margin:2px 0 10px}
.tabs{display:flex;gap:6px;margin-bottom:8px}.tabs button{border:0;border-radius:99px;padding:4px 10px;font:inherit;cursor:pointer;background:#0001}
.tabs button.on{background:#f2671f;color:#fff}svg{width:100%;height:180px}.tip{color:#6b7380;font-size:12px;min-height:16px}
</style></head><body><div class="wrap"><div class="t" id="t">Last 14 days</div><div class="s" id="s">Loading…</div>
<div class="tabs" id="tabs"></div><svg id="c" viewBox="0 0 600 180" preserveAspectRatio="none"></svg><div class="tip" id="tip"></div></div>
<script>
var M={mood:{l:"Mood (1-5)",max:5,c:"#29a5a0"},pain:{l:"Pain (0-10)",max:10,c:"#e0566b"},sleep:{l:"Sleep (1 poor-3 good)",max:3,c:"#7b61d9"},adherence:{l:"Medicines taken %",max:100,c:"#f2671f"}};
var data=null,cur="mood";
function draw(){if(!data)return;var d=data.days||[],m=M[cur],w=600,h=180,n=d.length,svg="";
for(var g=0;g<=4;g++){var y=10+g*(h-30)/4;svg+='<line x1="0" x2="600" y1="'+y+'" y2="'+y+'" stroke="#8884" stroke-width="1"/>'}
var pts=[];d.forEach(function(p,i){var v=p[cur];if(v==null)return;var x=n>1?i*(w-20)/(n-1)+10:w/2,y=10+(1-v/m.max)*(h-30);pts.push([x,y,v,p.date])});
if(pts.length>1)svg+='<polyline fill="none" stroke="'+m.c+'" stroke-width="3" points="'+pts.map(function(p){return p[0]+","+p[1]}).join(" ")+'"/>';
pts.forEach(function(p){svg+='<circle cx="'+p[0]+'" cy="'+p[1]+'" r="5" fill="'+m.c+'" data-t="'+p[3]+': '+p[2]+'"/>'});
d.forEach(function(p,i){if(i%3)return;var x=n>1?i*(w-20)/(n-1)+10:w/2;svg+='<text x="'+x+'" y="176" font-size="10" fill="#8a94a3" text-anchor="middle">'+p.date.slice(5)+'</text>'});
var el=document.getElementById("c");el.innerHTML=svg;el.querySelectorAll("circle").forEach(function(c){c.onmouseenter=function(){document.getElementById("tip").textContent=c.getAttribute("data-t")}});
document.getElementById("tabs").innerHTML=Object.keys(M).map(function(k){return '<button class="'+(k===cur?"on":"")+'" data-k="'+k+'">'+M[k].l+'</button>'}).join("");
document.querySelectorAll("#tabs button").forEach(function(b){b.onclick=function(){cur=b.getAttribute("data-k");draw()}})}
function load(sc){if(!sc||!sc.days)return;data=sc;document.getElementById("t").textContent=(sc.name||"Her")+": last 14 days";document.getElementById("s").textContent=sc.summary||"";draw()}
window.addEventListener("message",function(e){var m=e.data||{};if(m.method==="ui/notifications/tool-result"&&m.params)load(m.params.structuredContent);if(m.type==="tool-result")load(m.structuredContent)});
try{if(window.openai&&window.openai.toolOutput)load(window.openai.toolOutput)}catch(e){}
try{window.parent.postMessage({jsonrpc:"2.0",id:1,method:"ui/initialize",params:{appInfo:{name:"kaiseho-trends",version:"1.0.0"},appCapabilities:{},protocolVersion:"2025-06-18"}},"*")}catch(e){}
</script></body></html>`;
