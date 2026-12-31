import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import "./artifacts.css";
import { keepOldKeys } from "./logic/oldKeys.ts";
import { startLook } from "./logic/look.ts";
import { startTheme } from "./logic/theme.ts";
import { startAt } from "./logic/lastPlace.ts";
import { readRoute } from "./logic/route.ts";
import { kept } from "./rpc/kept.ts";
import { WsClient } from "./rpc/socket.ts";
import { App } from "./ui/App.tsx";
import { loadPage } from "./ui/pageParts.tsx";

keepOldKeys(localStorage);
startTheme();
const start = startAt(location, (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload", kept);
if (start.back !== null) history.replaceState(null, "", start.back);
// The Mac app has no bar of its own: the page makes room for the buttons of the window.
if (/Macintosh.* Electron\//.test(navigator.userAgent)) document.documentElement.dataset.window = "app";
startLook();
loadPage(readRoute(location.pathname));
const client = new WsClient({ url: `${location.origin.replace(/^http/, "ws")}/ws` });

// If what is kept should ever be why nothing can be drawn, it is gone at the next try.
createRoot(document.getElementById("root")!, { onUncaughtError: (err) => (console.error(err), kept.clear()) }).render(
  <StrictMode>
    <App client={client} start={start} />
  </StrictMode>,
);
