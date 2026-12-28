// Draws diagrams and charts for documents. The app shows the result as a picture, where no script can run.
"use strict";
// diagramLook stands in front of this: see diagram.js.
(() => {
  const tell = (data) => parent.postMessage(data, "*");
  let n = 0;
  let line = Promise.resolve();
  const load = (src) => new Promise((ok, no) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = () => no(new Error("The part that draws this could not be loaded. Restart Z7 Code.")); document.head.append(s); });
  const once = {};
  const lib = (name) => (once[name] ??= load(`/lib/${name}.js`));

  async function diagram(text, look) {
    await lib("mermaid");
    const { settings, text: whole, middle } = diagramLook(text, look);
    mermaid.initialize(settings);
    const { svg } = await mermaid.render(`drawn${(n += 1)}`, whole);
    const holder = document.createElement("div");
    holder.innerHTML = svg;
    const el = middle(holder.querySelector("svg"));
    const box = (el.getAttribute("viewBox") ?? "0 0 600 400").split(/[\s,]+/).map(Number);
    el.setAttribute("width", String(Math.ceil(box[2])));
    el.setAttribute("height", String(Math.ceil(box[3])));
    el.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    el.style.maxWidth = "";
    return { data: new XMLSerializer().serializeToString(el), width: Math.ceil(box[2]), height: Math.ceil(box[3]) };
  }

  async function chart(text, look) {
    let settings;
    try { settings = JSON.parse(text); } catch { throw new Error("The settings of this chart are not valid JSON."); }
    await lib("chart");
    const c = look.colors;
    const [width, height] = look.narrow ? [400, 270] : [760, 360];
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    canvas.style.cssText = `width:${width}px;height:${height}px`;
    document.body.append(canvas);
    Chart.defaults.color = c.quiet;
    Chart.defaults.borderColor = c.line;
    Chart.defaults.font.family = "system-ui, sans-serif";
    const palette = c.series;
    Chart.defaults.font.size = 13;
    Chart.defaults.elements.line.borderWidth = 2;
    Chart.defaults.elements.point.radius = 0;
    Chart.defaults.elements.bar.borderRadius = 2;
    Chart.defaults.datasets.bar.maxBarThickness = 44;
    Chart.defaults.plugins.legend.labels.boxWidth = 10;
    Chart.defaults.plugins.legend.labels.boxHeight = 10;
    Chart.defaults.scale.grid.drawTicks = false;
    Chart.defaults.scale.border.display = false;
    Chart.defaults.scale.ticks.padding = 8;
    Chart.defaults.scales.category.grid = { display: false };
    const round = /^(pie|doughnut|polarArea)$/.test(settings.type);
    (settings.data?.datasets ?? []).forEach((d, i) => {
      const own = round ? (d.data ?? []).map((_, k) => palette[k % palette.length]) : palette[i % palette.length];
      d.backgroundColor ??= settings.type === "line" || settings.type === "radar" ? own + "33" : own;
      d.borderColor ??= round ? c.page : own;
    });
    // With one row of values its name is no news.
    if (!round && (settings.data?.datasets ?? []).length < 2) ((settings.options ??= {}).plugins ??= {}).legend ??= { display: false };
    let made;
    try {
      made = new Chart(canvas, { ...settings, options: { ...settings.options, animation: false, responsive: false, devicePixelRatio: 2 } });
      return { data: made.toBase64Image("image/png"), width, height };
    } finally {
      made?.destroy();
      canvas.remove();
    }
  }

  addEventListener("message", (e) => {
    const m = e.source === parent ? e.data : null;
    if (m?.do === "ping") return tell({ what: "pong", n: m.n });
    if (m?.do !== "draw") return;
    // One after the other: the diagrams share one look.
    line = line.then(() => (m.kind === "chart" ? chart : diagram)(m.text, m.look)).then((r) => tell({ what: "drawn", id: m.id, ...r }), (err) => tell({ what: "drawn", id: m.id, data: null, why: String(err?.message ?? err).slice(0, 600) }));
  });
})();
