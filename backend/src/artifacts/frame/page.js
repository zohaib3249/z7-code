// The first thing in every page that Claude made. The page can change or remove any of this: nothing here is what
// keeps it closed. That is done by the frame and by what the server sends with it.
(() => {
  "use strict";
  const START = __START__;
  const tell = (data) => parent.postMessage(data, "*");
  const root = document.documentElement;
  const cut = (text, max) => { const t = String(text == null ? "" : text); return t.length > max ? t.slice(0, max) + "…" : t; };

  // ----- no page inside the page -----
  // The rules for loading don't cover calls between computers (WebRTC). They are taken away below, but a page inside
  // this one would have them again. It is removed before it can start. The page can't undo this: everything that is
  // used here was picked up before its first script ran.
  const { apply } = Reflect;
  const FRAMES = "iframe,frame,frameset,object,embed,fencedframe,portal";
  const { remove, insertAdjacentHTML, attachShadow } = Element.prototype;
  const { observe } = MutationObserver.prototype;
  const findIn = { document: Document.prototype.querySelector, shadow: DocumentFragment.prototype.querySelector };
  const watch = (place, find) => {
    const clear = () => { let el; while ((el = apply(find, place, [FRAMES]))) apply(remove, el, []); };
    apply(observe, new MutationObserver(clear), [place, { childList: true, subtree: true }]);
    clear();
  };
  const fix = (on, name, value) => { try { Object.defineProperty(on, name, { value, writable: false, configurable: false }); } catch {} };
  watch(document, findIn.document);
  fix(Element.prototype, "attachShadow", function (init) {
    // A copy of it would be one we don't know.
    const place = apply(attachShadow, this, [{ mode: init.mode, delegatesFocus: init.delegatesFocus === true, slotAssignment: init.slotAssignment ?? "named", clonable: false }]);
    watch(place, findIn.shadow);
    return place;
  });
  // The other ways to such a hidden part of a page.
  for (const on of [Element.prototype, ShadowRoot.prototype, Document.prototype, Document])
    for (const name of Object.getOwnPropertyNames(on)) if (/HTMLUnsafe$/.test(name)) fix(on, name, undefined);
  const add = (...texts) => apply(insertAdjacentHTML, document.body ?? root, ["beforeend", texts.join("")]);
  for (const [name, does] of [["write", add], ["writeln", add], ["open", () => document], ["close", () => {}]]) fix(Document.prototype, name, does);

  // Calls between computers are not covered by the rules for loading.
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCSessionDescription", "RTCIceCandidate", "RTCIceTransport", "WebTransport"]) {
    try { Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false }); } catch {}
  }

  // A closed page has no storage. What it puts into localStorage goes to the app, which gives it back the next time.
  let late = 0;
  const keep = (kept) => {
    clearTimeout(late);
    late = setTimeout(() => tell({ what: "keep", kept: Object.fromEntries(kept) }), 60);
  };
  for (const name of ["localStorage", "sessionStorage"]) {
    const kept = new Map(name === "localStorage" ? Object.entries(START.kept ?? {}) : []);
    const changed = () => name === "localStorage" && keep(kept);
    const store = { getItem: (k) => (kept.has(String(k)) ? kept.get(String(k)) : null), setItem: (k, v) => { kept.set(String(k), String(v)); changed(); }, removeItem: (k) => { kept.delete(String(k)); changed(); }, clear: () => { kept.clear(); changed(); }, key: (i) => [...kept.keys()][i] ?? null, get length() { return kept.size; } };
    try { Object.defineProperty(window, name, { value: store, configurable: true }); } catch {}
  }

  // ----- light or dark, as the app is -----
  const realMatch = window.matchMedia.bind(window);
  const asked = new Set();
  let dark = START.dark;
  const show = () => { root.dataset.theme = dark ? "dark" : "light"; root.style.colorScheme = dark ? "dark" : "light"; };
  window.matchMedia = (query) => {
    const m = /^\s*\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)\s*$/.exec(query);
    if (!m) return realMatch(query);
    const list = new EventTarget();
    const wants = m[1] === "dark";
    Object.defineProperties(list, { matches: { get: () => dark === wants }, media: { value: query } });
    list.onchange = null;
    list.addListener = (fn) => list.addEventListener("change", fn);
    list.removeListener = (fn) => list.removeEventListener("change", fn);
    asked.add(list);
    return list;
  };
  show();

  // ----- files that belong to it -----
  const files = new Map(START.files.map((f) => [f.name, f]));
  const bytesOf = (f) => Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
  const file = async (name, as = "text") => {
    const f = files.get(String(name).replace(/^(\.\/)?files\//, ""));
    if (!f) throw new Error("There is no file " + name + ". There is: " + ([...files.keys()].join(", ") || "none"));
    const bytes = bytesOf(f);
    return as === "json" ? JSON.parse(new TextDecoder().decode(bytes)) : as === "bytes" ? bytes : new TextDecoder().decode(bytes);
  };
  // Puts words into the user's message. They read and send it themselves.
  const say = (text) => tell({ what: "say", text: cut(text, 8000) });
  window.artifact = Object.freeze({ file, say, files: [...files.keys()], get dark() { return dark; } });

  // ----- what goes wrong -----
  let told = 0;
  const wrong = (kind, text, line) => { if (told++ < 20) tell({ what: "error", kind, text: cut(text, 500), line: Number(line) || null }); };
  addEventListener("error", (e) => {
    // One made of a component knows its lines itself.
    if (e.message) wrong("script", e.message, window.artifactLine ? window.artifactLine(e.error) : e.lineno);
    else if (e.target && e.target.tagName && !e.target.dataset?.blocked) wrong("load", (e.target.tagName === "SCRIPT" ? "A script" : e.target.tagName === "IMG" ? "A picture" : "Something") + " could not be loaded: " + cut(e.target.src || e.target.href || "", 200));
  }, true);
  addEventListener("unhandledrejection", (e) => wrong("script", e.reason && e.reason.message ? e.reason.message : String(e.reason), window.artifactLine?.(e.reason)));
  addEventListener("securitypolicyviolation", (e) => wrong("blocked", cut(e.blockedURI, 200)));

  // ----- links: the app asks the user, and opens them -----
  addEventListener("click", (e) => {
    if (marking) return;
    const a = e.target instanceof Element ? e.target.closest("a[href], area[href]") : null;
    if (!a) return;
    const to = a.getAttribute("href") ?? "";
    if (to.startsWith("#") || /^javascript:/i.test(to)) return;
    e.preventDefault();
    if (/^(https?|mailto):/i.test(a.href)) tell({ what: "link", url: cut(a.href, 2000) });
  }, true);

  // A form that is really sent would only end the page: it can't reach anybody.
  addEventListener("submit", (e) => e.preventDefault());
  HTMLFormElement.prototype.submit = () => {};

  // ----- marking a place to comment on -----
  let marking = false;
  const PLACES = { canvas: "the chart", img: "the picture", input: "the field", textarea: "the field", select: "the list", button: "the button", table: "the table" };
  const box = document.createElement("div");
  box.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;border:2px solid var(--accent,#1a5cb8);background:color-mix(in srgb,var(--accent,#1a5cb8) 14%,transparent);border-radius:6px;display:none";
  const over = (el) => {
    if (!el || el === root || el === document.body) return void (box.style.display = "none");
    const r = el.getBoundingClientRect();
    Object.assign(box.style, { display: "block", left: r.left - 3 + "px", top: r.top - 3 + "px", width: r.width + 6 + "px", height: r.height + 6 + "px" });
  };
  const stop = () => { marking = false; box.remove(); root.style.cursor = ""; };
  addEventListener("pointermove", (e) => marking && over(e.target), true);
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) addEventListener(type, (e) => { if (marking) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  addEventListener("click", (e) => {
    if (!marking) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const el = e.target instanceof Element ? e.target : root;
    const words = (el.innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim();
    const copy = el.cloneNode(true);
    if (copy.innerHTML && copy.innerHTML.length > 400) copy.innerHTML = "…";
    tell({ what: "spot", name: words ? "“" + cut(words, 60) + "”" : PLACES[el.tagName.toLowerCase()] ?? (el.closest("svg") ? "this part of the drawing" : "this place"), text: cut(copy.outerHTML, 900) + (words ? "\n" + cut(words, 600) : ""), line: Number(el.closest("[data-line]")?.dataset.line) || null });
    stop();
  }, true);
  addEventListener("keydown", (e) => { if (marking && e.key === "Escape") { stop(); tell({ what: "unmarked" }); } }, true);

  // ----- a picture of it -----
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  async function picture({ width, height, scale, whole }) {
    const page = root.cloneNode(true);
    const olds = root.querySelectorAll("canvas"), news = page.querySelectorAll("canvas");
    olds.forEach((c, i) => {
      const img = document.createElement("img");
      try { img.src = c.toDataURL(); } catch {}
      img.style.cssText = c.style.cssText;
      img.width = c.clientWidth; img.height = c.clientHeight;
      news[i].replaceWith(img);
    });
    const typed = root.querySelectorAll("input,textarea"), copies = page.querySelectorAll("input,textarea");
    typed.forEach((f, i) => f.tagName === "TEXTAREA" ? (copies[i].textContent = f.value) : f.checked ? copies[i].setAttribute("checked", "") : copies[i].setAttribute("value", f.value));
    page.querySelectorAll("script,noscript,link").forEach((s) => s.remove());
    const w = width ?? root.clientWidth;
    const h = whole ? Math.min(Math.max(root.scrollHeight, 50), 12000) : height ?? root.clientHeight;
    const back = getComputedStyle(root).backgroundColor, body = getComputedStyle(document.body).backgroundColor;
    const xml = new XMLSerializer().serializeToString(page).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w * scale}" height="${h * scale}" viewBox="0 0 ${w} ${h}"><foreignObject width="${w}" height="${h}">${xml}</foreignObject></svg>`;
    const img = new Image();
    await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error("no picture")); img.dataset.blocked = "1"; img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg); });
    await wait(50);
    const c = document.createElement("canvas");
    c.width = Math.min(w * scale, 16000); c.height = Math.min(h * scale, 16000);
    const x = c.getContext("2d");
    x.fillStyle = back !== "rgba(0, 0, 0, 0)" ? back : body !== "rgba(0, 0, 0, 0)" ? body : dark ? "#1a1a1a" : "#ffffff";
    x.fillRect(0, 0, c.width, c.height);
    x.drawImage(img, 0, 0);
    return c.toDataURL("image/png");
  }

  addEventListener("message", (e) => {
    const m = e.source === parent ? e.data : null;
    if (!m) return;
    if (m.do === "ping") tell({ what: "pong", n: m.n });
    else if (m.do === "theme") {
      if (dark === m.dark) return;
      dark = m.dark;
      show();
      for (const list of asked) { const event = new Event("change"); event.matches = list.matches; list.dispatchEvent(event); list.onchange?.(event); }
      dispatchEvent(new CustomEvent("themechange", { detail: { dark } }));
    } else if (m.do === "mark") {
      marking = m.on;
      if (marking) { root.append(box); root.style.cursor = "crosshair"; window.focus(); } else stop();
    } else if (m.do === "picture") picture(m).then((data) => tell({ what: "picture", id: m.id, data }), (err) => tell({ what: "picture", id: m.id, data: null, why: cut(err.message, 200) }));
    else if (m.do === "print") window.print();
  });
  addEventListener("load", () => tell({ what: "shown" }));
  document.currentScript?.remove();
})();
