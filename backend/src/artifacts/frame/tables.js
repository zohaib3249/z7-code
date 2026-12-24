// What a style can't know about a table: which columns are amounts, which cells hold sentences, and if it is wider than
// its place. It only adds marks; how they look stands in plain.css.
(() => {
  "use strict";
  // The same as isAmount in frontend/src/logic/cells.ts.
  const AMOUNT = /^[~≈<>≤≥+\-−–±]*\s*[€$£¥]?\s*[+\-−]?\d[\d.,\s]*(?:[a-z€$£¥%°]{1,3}|(?:\/|per )\w+)?$/i;
  const NOTHING = /^[\s\-–—?]*$/;
  const flag = (el, name, on) => { if (on !== el.hasAttribute(name)) el.toggleAttribute(name, on); };
  const look = (table) => {
    const rows = [...table.rows];
    const body = rows.filter((r) => r.parentElement.tagName !== "THEAD" && [...r.cells].some((c) => c.tagName === "TD")).slice(0, 300);
    const plain = rows.every((r) => [...r.cells].every((c) => c.colSpan === 1 && c.rowSpan === 1));
    const words = body.map((r) => [...r.cells].map((c) => c.querySelector("input,select,button,img,svg") ? "x" : c.textContent.trim()));
    if (plain) {
      const count = Math.max(0, ...rows.map((r) => r.cells.length));
      for (let i = 0; i < count; i += 1) {
        const some = words.map((r) => r[i] ?? "");
        const amounts = some.some((t) => /\d/.test(t)) && some.every((t) => AMOUNT.test(t) || NOTHING.test(t));
        for (const r of rows) if (r.cells[i]) flag(r.cells[i], "data-number", amounts && i > 0);
      }
    }
    body.forEach((r) => { for (const c of r.cells) flag(c, "data-long", c.tagName === "TD" && c.textContent.length > 60); });
    const own = /(^|[\s:])(min-)?w-/.test(table.className) || table.style.width;
    const room = table.parentElement.clientWidth;
    flag(table, "data-few", !own && room > 480);
    if (table.hasAttribute("data-few")) flag(table, "data-few", table.offsetWidth < room * 0.72);
    // A frame of the page's own, or the table inside another one, scrolls already.
    let up = table.parentElement;
    while (up && up !== document.body && !/auto|scroll/.test(getComputedStyle(up).overflowX)) up = up.parentElement;
    if (!up || up !== document.body) return;
    flag(table, "data-wide", false);
    flag(table, "data-wide", table.offsetWidth > table.parentElement.clientWidth + 1);
  };
  let asked = false;
  const all = () => { asked = false; for (const t of document.querySelectorAll("table")) look(t); watch.takeRecords(); };
  const soon = () => { if (!asked) { asked = true; requestAnimationFrame(all); } };
  const watch = new MutationObserver(soon);
  addEventListener("resize", soon);
  // Long paths and names may go on in the next line after a / or _. What React made it has to find again, so not there.
  const breaks = () => {
    if (document.getElementById("root")) return;
    for (const code of document.querySelectorAll(":not(pre) > code")) {
      if (code.children.length > 0 || code.textContent.length < 19) continue;
      const parts = code.textContent.split(/(?<=[\w)}\]][/._:-]+)(?=[\w({[*])|(?<=[a-z0-9])(?=[A-Z][a-z])/);
      code.replaceChildren(...parts.flatMap((p, i) => i === 0 ? [p] : [document.createElement("wbr"), p]));
    }
  };
  addEventListener("DOMContentLoaded", () => { breaks(); all(); watch.observe(document.body, { childList: true, subtree: true, characterData: true }); });
})();
