import { Hono } from "hono";
import { snapshot } from "../engine/metrics";

/**
 * GET /monitor       live observability page (public, read-only: routes, counts and timings only, no personal data)
 * GET /monitor/data  the numbers behind it, from real requests (engine/metrics.ts)
 */
export const monitorRoutes = new Hono();

monitorRoutes.get("/data", (c) => c.json(snapshot({ includeBackground: c.req.query("bg") === "1" })));

monitorRoutes.get("/", (c) => c.html(PAGE));

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>KaiseHo Monitor</title>
<style>
:root{--bg:#f4f1ec;--card:#fff;--ink:#1c2430;--muted:#6b7380;--line:#e6e1d8;--accent:#f2671f;--good:#1f9d55;--bad:#d64545;--blue:#3b82c4;--violet:#7c5cd6}
@media (prefers-color-scheme:dark){:root{--bg:#121820;--card:#1b2430;--ink:#e8edf3;--muted:#93a0ae;--line:#2a3542;--accent:#ff8a4c;--good:#44c47d;--bad:#ff6b6b;--blue:#6aaee8;--violet:#a48bff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
.wrap{max-width:1240px;margin:0 auto;padding:20px 16px 40px}
header{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;margin-bottom:16px}
h1{font-size:22px;margin:0;letter-spacing:-.02em}.sub{color:var(--muted);font-size:13px}
.live{display:inline-flex;align-items:center;gap:8px;background:var(--card);border:1px solid var(--line);border-radius:99px;padding:6px 12px;font-size:12.5px}
.dot{width:8px;height:8px;border-radius:50%;background:var(--good);box-shadow:0 0 0 0 var(--good);animation:p 1.6s infinite}@keyframes p{70%{box-shadow:0 0 0 8px transparent}}
.grid{display:grid;gap:14px}.kpis{grid-template-columns:repeat(auto-fit,minmax(200px,1fr))}
.card{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:16px 18px}
.k{color:var(--muted);font-size:12.5px;font-weight:600}.v{font-size:34px;font-weight:300;letter-spacing:-.04em;margin-top:6px;font-variant-numeric:tabular-nums}
.v small{font-size:13px;color:var(--muted);letter-spacing:0;margin-left:4px}.f{color:var(--muted);font-size:12px;margin-top:4px}
.two{grid-template-columns:1fr;margin-top:14px}@media(min-width:900px){.two{grid-template-columns:1fr 1fr}}
svg{width:100%;height:140px;display:block}.t{font-size:13px;font-weight:600;margin-bottom:8px;display:flex;justify-content:space-between}
table{width:100%;border-collapse:collapse;font-size:12.5px;font-variant-numeric:tabular-nums}th{text-align:left;color:var(--muted);font-weight:600;padding:6px 8px;border-bottom:1px solid var(--line)}
td{padding:6px 8px;border-bottom:1px solid var(--line);white-space:nowrap}td.r{max-width:340px;overflow:hidden;text-overflow:ellipsis}
.ok{color:var(--good);font-weight:600}.err{color:var(--bad);font-weight:700}.chip{display:inline-block;border-radius:99px;padding:1px 8px;font-size:11px;background:var(--line)}
.new{animation:fl 1.2s}@keyframes fl{from{background:rgba(242,103,31,.18)}to{background:transparent}}
label{font-size:12.5px;color:var(--muted);display:inline-flex;gap:6px;align-items:center}
.src{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
</style></head><body><div class="wrap">
<header><div><h1>KaiseHo · Live Monitor</h1><div class="sub">Every number below comes from real requests to the KaiseHo server (website, phone agents, Telegram, watch, Claude). Nothing is simulated.</div></div>
<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><label><input type="checkbox" id="bg"> include background polling</label><span class="live"><span class="dot"></span><span id="upd">connecting…</span></span></div></header>

<div class="grid kpis">
 <div class="card"><div class="k">Requests / minute</div><div class="v" id="rpm">–</div><div class="f" id="rpmf">last 60 seconds</div></div>
 <div class="card"><div class="k">Errors</div><div class="v" id="er">–</div><div class="f" id="erf">failed requests, last 5 min</div></div>
 <div class="card"><div class="k">Latency</div><div class="v" id="lat">–</div><div class="f" id="latf">average · P95, last 5 min</div></div>
 <div class="card"><div class="k">Active users & devices · right now</div><div class="v" id="act">–</div><div class="f" id="actf">talking to the server in the last 30 s</div><div class="src" id="srcs"></div></div>
</div>

<div class="grid two">
 <div class="card"><div class="t"><span>Requests and errors per minute</span><span class="sub">last 30 min</span></div><svg id="c1" viewBox="0 0 600 140" preserveAspectRatio="none"></svg></div>
 <div class="card"><div class="t"><span>Latency per minute (avg · P95)</span><span class="sub">ms</span></div><svg id="c2" viewBox="0 0 600 140" preserveAspectRatio="none"></svg></div>
</div>

<div class="grid two">
 <div class="card"><div class="t"><span>Live request log</span><span class="sub">newest first</span></div><div style="overflow:auto;max-height:420px"><table><thead><tr><th>Time</th><th>Request</th><th>Status</th><th>ms</th><th>From</th></tr></thead><tbody id="log"></tbody></table></div></div>
 <div class="card"><div class="t"><span>Busiest routes</span><span class="sub">last 5 min</span></div><table><thead><tr><th>Route</th><th>Count</th><th>Avg</th><th>P95</th></tr></thead><tbody id="routes"></tbody></table></div>
</div>
</div>
<script>
var seen = {};
function el(id){return document.getElementById(id)}
function esc(s){return String(s).replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;"}[c]})}
function ms(v){return v==null?"–":(v<10?v.toFixed(1):Math.round(v))}
function path(vals,max,h,w){var n=vals.length;return vals.map(function(v,i){var x=(i/(n-1))*w,y=h-((v||0)/max)*(h-10)-4;return (i?"L":"M")+x.toFixed(1)+","+y.toFixed(1)}).join(" ")}
function bars(series){var w=600,h=140,max=Math.max(1,Math.max.apply(null,series.map(function(s){return s.requests})));var bw=w/series.length;var out="";
 series.forEach(function(s,i){var bh=(s.requests/max)*(h-14);var eh=(s.errors/max)*(h-14);out+='<rect x="'+(i*bw+2)+'" y="'+(h-bh)+'" width="'+(bw-4)+'" height="'+bh+'" rx="3" fill="var(--blue)" opacity=".75"><title>'+s.requests+' requests, '+s.errors+' errors</title></rect>';if(eh>0)out+='<rect x="'+(i*bw+2)+'" y="'+(h-eh)+'" width="'+(bw-4)+'" height="'+eh+'" rx="3" fill="var(--bad)"/>'});return out}
function lines(series){var w=600,h=140,vals=series.map(function(s){return s.p95Ms||0}),max=Math.max(5,Math.max.apply(null,vals));
 return '<path d="'+path(series.map(function(s){return s.p95Ms||0}),max,h,w)+'" fill="none" stroke="var(--violet)" stroke-width="2.5"/><path d="'+path(series.map(function(s){return s.avgMs||0}),max,h,w)+'" fill="none" stroke="var(--accent)" stroke-width="2.5"/><text x="4" y="12" font-size="11" fill="var(--muted)">max '+Math.round(max)+' ms · orange = avg, purple = P95</text>'}
function tick(){fetch("/monitor/data?bg="+(el("bg").checked?1:0)).then(function(r){return r.json()}).then(function(d){
 el("rpm").innerHTML=d.requestsPerMin+'<small>req/min</small>';el("rpmf").textContent=d.requests5m+" in the last 5 min"+(d.backgroundPerMin&&!el("bg").checked?" · "+d.backgroundPerMin+" background polls/min hidden":"");
 el("er").innerHTML=d.failed5m+'<small>'+d.errorRate5m+'% error rate</small>';el("er").style.color=d.failed5m?"var(--bad)":"";el("erf").textContent=d.errorsLastMin+" in the last minute · failed = HTTP 4xx/5xx";
 el("lat").innerHTML=ms(d.avgMs5m)+'<small>ms avg</small> · '+ms(d.p95Ms5m)+'<small>ms P95</small>';
 el("act").innerHTML=d.activeUsers+'<small>online now</small>';el("actf").textContent="active in the last "+d.activeWindowSec+" s · "+d.active5m+" in the last 5 min";
 el("srcs").innerHTML=Object.keys(d.activeBySource).map(function(k){return '<span class="chip">'+esc(k)+' · '+d.activeBySource[k]+'</span>'}).join("");
 el("c1").innerHTML=bars(d.series);el("c2").innerHTML=lines(d.series);
 el("log").innerHTML=d.recent.map(function(r){var key=r.ts+r.route+r.ms;var cls=seen[key]?"":"new";seen[key]=1;return '<tr class="'+cls+'"><td>'+new Date(r.ts).toLocaleTimeString()+'</td><td class="r">'+r.method+' '+esc(r.route)+'</td><td class="'+(r.status>=400?"err":"ok")+'">'+r.status+'</td><td>'+ms(r.ms)+'</td><td><span class="chip">'+esc(r.source)+'</span></td></tr>'}).join("")||'<tr><td colspan="5" class="sub">No requests yet. Use KaiseHo in another tab and watch them appear.</td></tr>';
 el("routes").innerHTML=d.topRoutes.map(function(r){return '<tr><td class="r">'+esc(r.route)+'</td><td>'+r.count+'</td><td>'+ms(r.avgMs)+'</td><td>'+ms(r.p95Ms)+'</td></tr>'}).join("")||'<tr><td colspan="4" class="sub">–</td></tr>';
 el("upd").textContent="live · updated "+new Date(d.now).toLocaleTimeString();
}).catch(function(){el("upd").textContent="reconnecting…"})}
tick();setInterval(tick,2000);el("bg").onchange=tick;
</script></body></html>`;
