import { onDevice } from "../../logic/devices.ts";
import { RequestError, type WsClient } from "../../rpc/socket.ts";

let known: { client: WsClient; answer: Promise<number> } | null = null;
let n = 0;

/**
 * An address for one closed frame, new every time. Browsers give every name a process of its own, so a page that hangs
 * stops neither the app nor another page, also not after it was closed. All names under "localhost" are this computer.
 */
export async function frameHost(client: WsClient): Promise<string> {
  if (onDevice()) throw new RequestError({ code: "conflict", message: "Made pages and drawings only show on the computer Z7 Code runs on. Open this one there." });
  return `http://${Date.now().toString(36)}-${(n += 1)}.localhost:${await framePort(client)}`;
}

function framePort(client: WsClient): Promise<number> {
  if (known?.client !== client) {
    const answer = client.request("artifacts.frame", {}).then(({ port }) => port);
    const mine = { client, answer };
    known = mine;
    const forget = () => {
      if (known === mine) known = null;
    };
    answer.catch(forget);
    // After a restart it has another port.
    const off = client.onStatus(() => {
      if (client.status === "open") return;
      off();
      forget();
    });
  }
  return known!.answer;
}
