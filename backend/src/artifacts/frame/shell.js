// Runs in the outer page of the closed frame. It hands words between the app and the page inside, and nothing else.
"use strict";
(() => {
  const inner = document.getElementById("inner");
  let app = null;
  let filled = false;
  let answered = 0;
  addEventListener("message", (e) => {
    if (e.source === parent && parent !== window) {
      app = e.origin;
      filled ||= e.data?.do === "show";
      inner.contentWindow.postMessage(e.data, "*");
    } else if (e.source === inner.contentWindow) {
      answered = performance.now();
      if (app !== null && e.data?.n !== "shell") parent.postMessage({ from: "inside", data: e.data }, app);
    }
  });
  // The page removes every page inside it before it starts. Should one get through, all of it goes.
  setInterval(() => {
    if (!inner.isConnected || inner.contentWindow.length === 0) return;
    inner.remove();
    parent.postMessage({ from: "frame", what: "left" }, "*");
  }, 200);
  inner.addEventListener("load", () => {
    if (!filled) return parent.postMessage({ from: "frame", what: "ready" }, "*");
    // Filled, or the page inside went somewhere else. An address that is not allowed gives an empty page that never answers.
    const asked = performance.now();
    inner.contentWindow.postMessage({ do: "ping", n: "shell" }, "*");
    // Twice, because a script that is busy keeps this page busy too, and its answer comes after that.
    setTimeout(() => setTimeout(() => answered < asked && parent.postMessage({ from: "frame", what: "left" }, "*"), 500), 3000);
  });
})();
