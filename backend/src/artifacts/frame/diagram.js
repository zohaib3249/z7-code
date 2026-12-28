// How a Mermaid diagram looks, in documents (draw.js) and in pages (frontend/src/kit/diagrams.tsx). It gets the colours as
// #rrggbb: Mermaid counts with them. Agents name a colour by what a thing is, like API:::service.
const diagramLook = (() => {
  "use strict";
  /** What a thing in a design is → its place in the row of eight colours. The same as in frontend/src/kit/diagrams.tsx. */
  const KINDS = { person: 1, app: 1, gateway: 6, service: 5, worker: 2, queue: 4, database: 3, storage: 3, cache: 7, outside: 8, blue: 1, orange: 2, green: 3, yellow: 4, purple: 5, teal: 6, pink: 7, grey: 8 };
  const parts = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  /** So much of `a` in `b`. */
  const mix = (a, b, much) => { const [x, y] = [parts(a), parts(b)]; return "#" + x.map((v, i) => Math.round(v * much + y[i] * (1 - much)).toString(16).padStart(2, "0")).join(""); };
  /** Mermaid sets the names of states too far to the left when they are plain text. */
  const middle = (svg) => {
    for (const label of svg.querySelectorAll("g.statediagram-state > g.label")) {
      const at = /translate\(\s*[-\d.]+[ ,]+([-\d.]+)\s*\)/.exec(label.getAttribute("transform") ?? "");
      if (!at || label.querySelector("foreignObject")) continue;
      label.setAttribute("transform", `translate(0, ${at[1]})`);
      label.querySelectorAll("text").forEach((t) => t.setAttribute("text-anchor", "middle"));
    }
    return svg;
  };
  return (text, { dark, colors: c, font = "system-ui, sans-serif" }) => {
    const soft = (s) => mix(s, c.page, dark ? 0.24 : 0.13);
    const edge = (s) => mix(s, c.page, dark ? 0.75 : 0.7);
    const [one, , , four, five] = c.series;
    const settings = {
      startOnLoad: false, securityLevel: "strict", theme: "base", darkMode: dark, fontFamily: font, htmlLabels: false, flowchart: { htmlLabels: false, curve: "monotoneY", wrappingWidth: 210, nodeSpacing: 36, rankSpacing: 44, padding: 12 }, sequence: { useMaxWidth: false, messageFontSize: 14, actorFontSize: 14, noteFontSize: 14, mirrorActors: false, bottomMarginAdj: 18 }, look: "classic", suppressErrorRendering: true, maxTextSize: 500000,
      // The words on a line stand on the page, not on a field of their own.
      themeCSS: `.edgeLabel rect, .edgeLabel .label rect, .edgeLabels rect { fill: ${c.page} !important; opacity: 1 !important; } .edgeLabel .label text, .edgeLabel text { fill: ${c.ink}; }`,
      themeVariables: {
        darkMode: dark, background: c.page, primaryColor: soft(one), primaryTextColor: c.ink, primaryBorderColor: edge(one), lineColor: c.quiet, textColor: c.ink, secondaryColor: soft(five), tertiaryColor: c.card, mainBkg: soft(one), nodeBorder: edge(one), clusterBkg: mix(c.raised, c.page, 0.6), clusterBorder: c.edge, titleColor: c.ink, edgeLabelBackground: c.page,
        actorBkg: soft(one), actorBorder: edge(one), actorTextColor: c.ink, actorLineColor: c.edge, signalColor: c.quiet, signalTextColor: c.ink, activationBkgColor: soft(five), activationBorderColor: edge(five), labelBoxBkgColor: soft(five), labelBoxBorderColor: edge(five), labelTextColor: c.ink, loopTextColor: c.ink, noteBkgColor: soft(four), noteBorderColor: edge(four), noteTextColor: c.ink,
        sequenceNumberColor: c.page, rowOdd: c.page, rowEven: c.card, labelBackgroundColor: c.page, transitionLabelColor: c.ink,
        fontSize: "14px", useGradient: false, dropShadow: "none", ...Object.fromEntries(c.series.flatMap((s, i) => [[`pie${i + 1}`, s], [`git${i}`, s], [`cScale${i}`, soft(s)], [`cScaleLabel${i}`, c.ink], [`cScalePeer${i}`, edge(s)]])),
      },
    };
    // A colour that is used and not described gets the app's own.
    if (/^\s*(flowchart|graph|stateDiagram|classDiagram|erDiagram)/m.test(text)) {
      const used = new Set([...text.matchAll(/:::\s*([a-z]+)/g), ...text.matchAll(/^\s*class\s+[\w,\s]+?\s([a-z]+)\s*;?\s*$/gm)].map((m) => m[1]));
      const lines = [...used].filter((k) => Object.hasOwn(KINDS, k) && !new RegExp(`classDef\\s+([\\w,]*,)?${k}\\b`).test(text)).map((k) => { const s = c.series[KINDS[k] - 1]; return `classDef ${k} fill:${soft(s)},stroke:${edge(s)},color:${c.ink}`; });
      if (lines.length > 0) text = `${text.trimEnd()}\n${lines.join("\n")}\n`;
    }
    return { settings, text, middle };
  };
})();
