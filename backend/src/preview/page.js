// Runs inside the page that is shown in the preview, put there by proxy.ts. It tells the app where the page is, and
// what the user points at. It can do nothing else: the app takes every word of it as text from the page.
(() => {
  "use strict";
  if (window.__z7Preview) return;
  window.__z7Preview = true;
  /** Else it is a window of its own, or Claude looks: only the addresses are of use there. */
  const inside = window !== parent;
  /** Where the page's own server is, and where it is outside of the preview. */
  const PORTS = [/* ports */];
  /** Programs that run beside it. */
  const OTHERS = [/* others */];
  const say = (m) => inside && parent.postMessage({ from: "z7-preview", ...m }, "*");
  const short = (text, max) => (text = String(text ?? "").replace(/\s+/g, " ").trim()).length > max ? `${text.slice(0, max - 1)}…` : text;
  // ---------- addresses with the port written in them ----------

  /** The page's own server by its full address is this one here. */
  const mine = (to) => {
    let url;
    try {
      url = new URL(to, document.baseURI);
    } catch {
      return null;
    }
    if (!/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/.test(url.hostname) || !/^(https?|wss?):$/.test(url.protocol) || url.host === location.host) return null;
    const port = Number(url.port || 80);
    if (!PORTS.includes(port) && !OTHERS.includes(port)) return null;
    return `${url.protocol.startsWith("ws") ? "ws:" : "http:"}//${location.host}${PORTS.includes(port) ? "" : `/__z7/at/${port}`}${url.pathname}${url.search}${url.hash}`;
  };
  /** Nobody answered, or the answer is not for this page: the browser does not tell which. */
  const silent = (to) => {
    try {
      const { origin } = new URL(to, document.baseURI);
      if (origin !== location.origin && origin !== "null") say({ what: "silent", text: short(origin, 300) });
    } catch {
      // not an address
    }
  };
  const ask = window.fetch;
  window.fetch = function (input, init) {
    const isRequest = input instanceof Request;
    const to = isRequest ? input.url : String(input);
    const own = mine(to);
    const answer = ask.call(this, own === null ? input : isRequest ? new Request(own, input) : own, init);
    answer.catch((e) => e instanceof TypeError && silent(own ?? to));
    return answer;
  };
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, to, ...rest) {
    const own = mine(to);
    this.addEventListener("error", () => silent(own ?? to), { once: true });
    return open.call(this, method, own ?? to, ...rest);
  };
  for (const name of ["WebSocket", "EventSource"]) window[name] = new Proxy(window[name], { construct: (Real, [to, ...rest], as) => Reflect.construct(Real, [mine(to) ?? to, ...rest], as) });
  const beacon = navigator.sendBeacon;
  navigator.sendBeacon = function (to, data) {
    return beacon.call(this, mine(to) ?? to, data);
  };

  if (!inside) return;

  // ---------- where the page is, and what goes wrong in it ----------

  const here = (first) => say({ what: "here", first: first === true, path: short(location.pathname + location.search + location.hash, 1000), title: short(document.title, 200) });

  for (const name of ["pushState", "replaceState"]) {
    const real = history[name];
    history[name] = function (...args) {
      const r = real.apply(this, args);
      here();
      return r;
    };
  }
  addEventListener("popstate", here);
  addEventListener("hashchange", here);
  addEventListener("load", here);
  addEventListener("error", (e) => e.message && say({ what: "error", text: short(`${e.message}${e.filename ? ` (${decodeURIComponent(new URL(e.filename, location.href).pathname)}:${e.lineno})` : ""}`, 1000) }));
  addEventListener("unhandledrejection", (e) => say({ what: "error", text: short(e.reason?.message ?? e.reason, 1000) }));

  const words = (v) => {
    if (typeof v === "string") return v;
    if (v instanceof Error) return v.message;
    try {
      return JSON.stringify(v) ?? String(v);
    } catch {
      return String(v);
    }
  };
  const loud = console.error;
  console.error = function (...args) {
    loud.apply(this, args);
    const [first, ...rest] = args;
    const text = typeof first === "string" ? first.replace(/%[sdifoOc]/g, (sign) => (rest.length === 0 ? sign : sign === "%c" ? (rest.shift(), "") : words(rest.shift()))) : words(first);
    say({ what: "console", text: short([text, ...rest.map(words)].join(" "), 1000) });
  };

  // A page that can't be put together: Vite shows it over the page.
  new MutationObserver((all) => {
    for (const { addedNodes } of all) for (const n of addedNodes) if (n.localName === "vite-error-overlay") say({ what: "error", text: short(n.shadowRoot?.querySelector(".message")?.textContent ?? "It could not be put together.", 1000) });
  }).observe(document, { childList: true, subtree: true });

  // ---------- pointing at something ----------

  let on = false;
  let color = "#C2407A";
  let host = null;
  let frame = null;
  let kept = null;
  let shown = null;
  const draw = () => {
    if (!frame) return;
    const el = kept?.isConnected ? kept : on ? shown : null;
    if (!el) return void (frame.style.display = "none");
    const r = el.getBoundingClientRect();
    Object.assign(frame.style, { display: "block", left: `${r.left - 6}px`, top: `${r.top - 6}px`, width: `${r.width + 12}px`, height: `${r.height + 12}px`, borderColor: color });
  };
  const show = (el) => {
    shown = el;
    if (!host) {
      host = document.createElement("div");
      host.setAttribute("aria-hidden", "true");
      host.style.cssText = "all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647";
      frame = document.createElement("div");
      frame.style.cssText = "position:fixed;box-sizing:border-box;border:2px solid;border-radius:10px;display:none";
      host.attachShadow({ mode: "closed" }).append(frame);
    }
    if (!host.isConnected) document.documentElement.append(host);
    draw();
    clearInterval(show.again);
    if (on || kept) show.again = setInterval(() => (on || kept ? draw() : clearInterval(show.again)), 100);
  };
  const at = (e) => {
    const el = e.composedPath?.()[0] ?? e.target;
    return el instanceof Element ? el : (el?.parentElement ?? null);
  };

  const KIND = { a: "link", button: "button", img: "picture", svg: "icon", input: "field", textarea: "field", select: "list", h1: "title", h2: "title", h3: "title", h4: "title", nav: "menu", table: "table", ul: "list", ol: "list", form: "form", header: "header", footer: "footer", label: "label", p: "text", video: "video" };
  const ROLE = { button: "button", link: "link", tab: "tab", menuitem: "menu item", checkbox: "checkbox", switch: "switch", dialog: "window", heading: "title", img: "picture" };
  function nameOf(el) {
    const tag = el.tagName.toLowerCase();
    const kind = ROLE[el.getAttribute("role")] ?? (tag === "input" && ["submit", "button"].includes(el.type) ? "button" : KIND[tag]) ?? "area";
    const words = el.getAttribute("aria-label") || el.getAttribute("alt") || (tag === "input" ? (el.type === "submit" ? el.value : (el.labels?.[0]?.innerText ?? el.placeholder)) : null) || (el.innerText ?? el.textContent);
    const text = short(words, 40);
    return text === "" ? kind : `${text} ${kind}`;
  }
  function selectorOf(el) {
    const parts = [];
    for (let e = el; e && e !== document.documentElement && parts.length < 6; e = e.parentElement) {
      const test = e.getAttribute("data-testid");
      if (e.id && !/\d{3}|:/.test(e.id)) {
        parts.unshift(`#${CSS.escape(e.id)}`);
        break;
      }
      const tag = e.tagName.toLowerCase();
      if (test) {
        parts.unshift(`[data-testid=${JSON.stringify(test)}]`);
        break;
      }
      const same = e.parentElement ? [...e.parentElement.children].filter((c) => c.tagName === e.tagName) : [e];
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(e) + 1})` : tag);
    }
    return parts.join(" > ");
  }
  /** The names in the code, if the page is made with React or Vue. */
  function componentsOf(el) {
    const names = [];
    const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
    for (let f = key ? el[key] : null; f && names.length < 4; f = f.return) {
      const name = typeof f.type === "function" ? f.type.displayName || f.type.name : null;
      if (name && !names.includes(name)) names.push(name);
    }
    for (let v = el.__vueParentComponent; v && names.length < 4; v = v.parent) {
      const name = v.type?.name || v.type?.__name;
      if (name && !names.includes(name)) names.push(name);
    }
    return names;
  }
  function pick(el) {
    on = false;
    kept = el;
    show(el);
    const open = el.cloneNode(false).outerHTML;
    const text = short(el.innerText ?? "", 200);
    say({
      what: "picked",
      name: nameOf(el),
      about: [`Where: ${short(selectorOf(el), 300)}`, `HTML: ${short(open, 600)}`, ...(text ? [`Text in it: ${text}`] : []), ...(componentsOf(el).length ? [`Components: ${componentsOf(el).map((n) => short(n, 60)).join(" in ")}`] : [])].join("\n"),
    });
  }
  const over = (e) => on && show(at(e));
  const stop = (e) => {
    if (!on) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type !== "click") return;
    const el = at(e);
    if (el) pick(el);
  };
  addEventListener("pointermove", over, true);
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "touchstart", "touchend"]) addEventListener(type, stop, { capture: true, passive: false });
  addEventListener("focusin", (e) => on && show(at(e)), true);
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && (on || kept)) {
      on = false;
      kept = null;
      draw();
      e.stopImmediatePropagation();
      say({ what: "left" });
    } else if (on && e.key === "Enter" && document.activeElement && document.activeElement !== document.body) {
      e.preventDefault();
      e.stopImmediatePropagation();
      pick(document.activeElement);
    }
  }, true);

  // The page may fill the whole window, and the app does not hear the keys that are pressed in here.
  addEventListener("keydown", (e) => e.key === "Escape" && !e.defaultPrevented && say({ what: "escape" }));

  // ---------- links out of this computer ----------

  addEventListener("click", (e) => {
    const a = e.defaultPrevented || on ? null : at(e)?.closest?.("a[href]");
    if (!a || !/^https?:$/.test(a.protocol)) return;
    const own = mine(a.href);
    if (own === null && a.origin === location.origin && (!a.target || a.target === "_self")) return;
    e.preventDefault();
    leave(a.href);
  });
  /** There is one window here: what wants a new one opens in it, or is only named when it is not of this page. */
  function leave(to) {
    const url = new URL(mine(to) ?? to, location.href);
    if (url.origin === location.origin) location.href = url.href;
    else if (/^https?:$/.test(url.protocol)) say({ what: "outside", url: short(url.href, 2000) });
  }
  window.open = (to) => (to ? leave(to) : undefined, null);

  addEventListener("message", (e) => {
    const m = e.source === parent && e.data?.to === "z7-preview" ? e.data : null;
    if (!m) return;
    if (m.do === "hello") here();
    else if (m.do === "pick") {
      if (/^#[0-9a-f]{6}$/i.test(m.color)) color = m.color;
      on = m.on === true;
      if (on) kept = null;
      show(null);
      if (on) say({ what: "picking" });
    } else if (m.do === "clear") {
      on = false;
      kept = null;
      draw();
    } else if (m.do === "reload") location.reload();
    else if (m.do === "back") history.back();
  });
  here(true);
})();
