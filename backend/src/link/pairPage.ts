import { createHash } from "node:crypto";

// All that somebody who is not paired gets to see. It stands alone, so nothing else has to be open to them.

const SCRIPT = `"use strict";
const $=(id)=>document.getElementById(id);
const post=(path,body)=>fetch(path,{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify(body||{})});
const say=(text,bad)=>{$("said").textContent=text;$("said").className=bad?"bad":""};
const endOf=(text)=>text.includes("#")?text.slice(text.lastIndexOf("#")+1):text;
const end=location.hash.slice(1);
if(end)$("link").hidden=true;
// A phone: to the Android app when it is there, and in the app to its scanner.
const app=$("app"),lead=(text,href)=>{app.textContent=text;app.href=href;app.hidden=false};
if(navigator.userAgent.includes("Z7CodeApp")){if(!end)lead("Scan the QR code","z7-code://scan")}
else if(/Android/.test(navigator.userAgent)&&/^[A-Z0-9]{10}$/.test(end))lead("Open in the Z7 Code app","intent://connect/"+location.hostname+"/"+end+"#Intent;scheme=z7-code;package=io.github.zohaib3249.z7code;S.browser_fallback_url="+encodeURIComponent(location.href)+";end");
// Another link for the same address is no new page to the browser.
addEventListener("hashchange",()=>location.reload());
(end?$("code"):app.hidden?$("end"):app).focus();
const open=()=>{history.replaceState(null,"","/");location.reload()};
// Opened from another app the browser keeps back that this device is known, until this page asks.
// A device that was removed at the computer (401) loses what the app kept here of the chats.
post("/pair/known").then((r)=>{if(r.status===401){try{localStorage.clear()}catch{}}if(r.status===204&&!sessionStorage.tried){sessionStorage.tried="1";location.reload()}}).catch(()=>{});
// 1 = type the code, 2 = say yes on the computer, 3 = connected.
const step=(n)=>{
  document.body.dataset.step=n;
  $("title").textContent=n===1?"Type the code":n===2?"Say yes on your computer":"Connected";
  $("about").textContent=n===1?"It is on your computer, below the QR code.":n===2?"It asks there if this device may connect. This page goes on by itself.":"Opening Z7 Code\u2026";
};
const busy=(on)=>{for(const el of document.querySelectorAll("input,button"))el.disabled=on};
async function wait(){
  for(;;){
    await new Promise((r)=>setTimeout(r,1500));
    let state;
    try{state=(await(await post("/pair/wait")).json()).state}catch{continue}
    if(state==="asked")continue;
    if(state==="yes"){step(3);return open()}
    busy(false);step(1);$("code").value="";
    return say("It was not allowed on the computer, or nobody answered there. Make a new link and code there, then try again.",true);
  }
}
$("form").addEventListener("submit",async(e)=>{
  e.preventDefault();
  busy(true);say("One moment\\u2026");
  try{
    const r=await post("/pair/ask",{end:end||endOf($("end").value),code:$("code").value});
    if((await r.json()).state==="asked"){say("");step(2);return wait()}
    say("This link and code don\\u2019t work. Look at the code again. A code works once and for 5 minutes: if it is older, make a new link and code on the computer.",true);
  }catch{say("The computer did not answer. Check that it is awake, then try again.",true)}
  busy(false);$("code").focus();$("code").select();
});`;

const hash = createHash("sha256").update(SCRIPT).digest("base64");
export const PAIR_RULES = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; manifest-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`;

export const PAIR_PAGE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>Z7 Code</title>
<link rel="manifest" href="/manifest.json">
<link rel="apple-touch-icon" href="/icon-180.png">
<style>
:root{color-scheme:light dark;--page:light-dark(#fbfbfe,#0b0b13);--card:light-dark(#fff,#13131d);--line:light-dark(#e6e6ef,#262633);--edge:light-dark(#c9c9d6,#444456);--ink:light-dark(#17171f,#f1f1f6);--quiet:light-dark(#62626d,#a3a3b2);--main:light-dark(#4f49c9,#5d57db);--accent:light-dark(#4f49c9,#a9a6f5);--good:light-dark(#047857,#34d399);--bad:light-dark(#b3261e,#ff8a80)}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;min-height:100dvh;display:flex;flex-direction:column;background:var(--page);color:var(--ink);font:15px/1.5 system-ui,sans-serif}
header{display:flex;align-items:center;gap:10px;height:56px;padding:0 20px;font-size:17px;font-weight:500}
header svg{width:28px;height:28px;border-radius:8px;background:linear-gradient(#5a55d6,#3f39ad)}
main{width:min(100%,440px);margin:auto;padding:16px 24px 48px}
h1{font-size:23px;line-height:1.25;font-weight:500;margin:0 0 8px;text-align:center}
p{margin:0;color:var(--quiet);text-align:center}
form{display:grid;gap:16px;margin:28px 0 0}
label{display:grid;gap:6px;font-size:14px}
input{width:100%;min-height:52px;padding:0 14px;border:1px solid var(--edge);border-radius:12px;background:var(--card);color:inherit;font:16px ui-monospace,monospace}
#code{text-transform:uppercase;letter-spacing:.18em;font-size:24px;min-height:60px;text-align:center}
button,a{display:grid;place-items:center;width:100%;min-height:52px;border:0;border-radius:12px;background:var(--main);color:#fff;font:500 16px system-ui,sans-serif;text-decoration:none}
a{margin-top:28px;background:none;border:1px solid var(--edge);color:inherit}
button:disabled,input:disabled{opacity:.5}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
ol{list-style:none;margin:28px 0 0;padding:4px 0;border:1px solid var(--line);border-radius:14px;background:var(--card)}
li{display:flex;align-items:center;gap:14px;padding:13px 16px;color:var(--quiet)}
li+li{border-top:1px solid var(--line)}
li::before{content:"";flex:none;width:20px;height:20px;border:2px solid var(--edge);border-radius:50%}
[data-step="1"] li:nth-child(1),[data-step="2"] li:nth-child(2),[data-step="3"] li:nth-child(3){color:var(--ink);font-weight:500}
[data-step="1"] li:nth-child(1)::before{border-color:var(--accent);background:radial-gradient(var(--accent) 35%,transparent 40%)}
[data-step="2"] li:nth-child(2)::before,[data-step="3"] li:nth-child(3)::before{border-color:var(--accent) var(--accent) var(--accent) transparent;animation:turn 1s linear infinite}
[data-step="2"] li:nth-child(1)::before,[data-step="3"] li:nth-child(-n+2)::before{border-color:var(--good);background:var(--good);box-shadow:inset 0 0 0 3px var(--card)}
[data-step="2"] form,[data-step="3"] form,[data-step="2"] #app,[data-step="3"] #app{display:none}
#said{margin-top:16px}
#said:empty{display:none}
.bad{color:var(--bad)}
@keyframes turn{to{transform:rotate(1turn)}}
@media(prefers-reduced-motion:reduce){li::before{animation-duration:4s!important}}
</style>
<body data-step="1">
<header><svg viewBox="-4 -4 24 24" fill="none" stroke="#fff" stroke-width="2.2" aria-hidden="true"><path d="M2.2 3.2H13L3 12.8h10.8"/></svg>Z7 Code</header>
<main>
<div role="status" aria-live="polite"><h1 id="title">Type the code</h1>
<p id="about">It is on your computer: Settings, Phone and other devices.</p></div>
<a id="app" hidden></a>
<form id="form">
<label id="link">The link, or its end after #<input id="end" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
<label>Code<input id="code" required autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="12"></label>
<button>Connect</button>
</form>
<p id="said" role="status" aria-live="polite"></p>
<ol><li>Type the code</li><li>Say yes on your computer</li><li>Open Z7 Code</li></ol>
<noscript><p class="bad">Switch on JavaScript for this page, then load it again.</p></noscript>
</main>
<script>${SCRIPT}</script>
</html>`;
