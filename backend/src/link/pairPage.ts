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
post("/pair/known").then((r)=>{if(r.status===204&&!sessionStorage.tried){sessionStorage.tried="1";location.reload()}}).catch(()=>{});
const busy=(on)=>{for(const el of document.querySelectorAll("input,button"))el.disabled=on};
async function wait(){
  for(;;){
    await new Promise((r)=>setTimeout(r,1500));
    let state;
    try{state=(await(await post("/pair/wait")).json()).state}catch{continue}
    if(state==="asked")continue;
    if(state==="yes"){say("Connected.");return open()}
    busy(false);$("code").value="";
    return say("It was not allowed on the computer, or nobody answered there. Make a new link and code there, then try again.",true);
  }
}
$("form").addEventListener("submit",async(e)=>{
  e.preventDefault();
  busy(true);say("One moment\\u2026");
  try{
    const r=await post("/pair/ask",{end:end||endOf($("end").value),code:$("code").value});
    if((await r.json()).state==="asked"){say("Now say yes on the computer. This page goes on by itself.");return wait()}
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
:root{color-scheme:light dark;--page:light-dark(#fafafb,#101014);--card:light-dark(#fff,#18181d);--line:light-dark(#dcdce2,#34343c);--ink:light-dark(#1b1b20,#ececf1);--quiet:light-dark(#62626d,#a0a0ab);--main:light-dark(#4b4bd6,#6a6af0);--bad:light-dark(#b3261e,#ff8a80)}
body{margin:0;min-height:100dvh;display:grid;place-items:center;background:var(--page);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
main{box-sizing:border-box;width:min(100%,400px);padding:24px}
h1{font-size:20px;font-weight:500;margin:0 0 4px}
p{margin:0;color:var(--quiet)}
form{display:grid;gap:16px;margin:24px 0 16px}
label{display:grid;gap:4px;font-size:14px}
label[hidden]{display:none}
input{box-sizing:border-box;width:100%;min-height:44px;padding:0 12px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:inherit;font:16px ui-monospace,monospace}
#code{text-transform:uppercase;letter-spacing:.12em;font-size:20px}
button{min-height:44px;border:0;border-radius:6px;background:var(--main);color:#fff;font:500 16px system-ui,sans-serif}
button:disabled,input:disabled{opacity:.5}
:focus-visible{outline:2px solid var(--main);outline-offset:2px}
a{display:grid;place-items:center;min-height:44px;margin:24px 0 0;border:1px solid var(--line);border-radius:6px;color:inherit;font-weight:500;text-decoration:none}
a[hidden]{display:none}
.bad{color:var(--bad)}
</style>
<main>
<h1>Connect to Z7 Code</h1>
<p>The code is on the computer: Settings, Phone and other devices.</p>
<a id="app" hidden></a>
<form id="form">
<label id="link">The link, or its end after #<input id="end" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
<label>Code<input id="code" required autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="12"></label>
<button>Connect</button>
</form>
<p id="said" role="status" aria-live="polite"></p>
<noscript><p class="bad">Switch on JavaScript for this page, then load it again.</p></noscript>
</main>
<script>${SCRIPT}</script>
</html>`;
