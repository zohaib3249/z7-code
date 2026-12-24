import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import "./artifacts.css";
import { keepOldKeys } from "./logic/oldKeys.ts";
import { startLook } from "./logic/look.ts";
import { startTheme } from "./logic/theme.ts";
import { WsClient } from "./rpc/socket.ts";
import { App } from "./ui/App.tsx";

keepOldKeys(localStorage);
startTheme();
// The Mac app has no bar of its own: the page makes room for the buttons of the window.
if (navigator.userAgent.includes(" Electron/")) document.documentElement.dataset.window = "app";
startLook();
const client = new WsClient({ url: `${location.origin.replace(/^http/, "ws")}/ws` });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App client={client} />
  </StrictMode>,
);
