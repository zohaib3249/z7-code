import { connect } from "node:net";
import type { DbKind } from "../../../../shared/database.ts";

/** MySQL speaks first; the others wait to be asked. */
const LISTEN_MS = 120;
const ANSWER_MS = 300;

/** "Can we encrypt?" Postgres answers with one letter, and writes nothing down. */
const POSTGRES = Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]);
/** The first thing said to SQL Server: a version, and that encryption is not wished. */
const SQLSERVER = Buffer.from([0x12, 1, 0, 26, 0, 0, 0, 0, /* version at 11, 6 long */ 0, 0, 11, 0, 6, /* encryption at 17 */ 1, 0, 17, 0, 1, 255, 0, 0, 0, 0, 0, 0, 2]);

type Spoken = { at: "first" | "answer"; data: Buffer } | null;

/** Connects, listens for a bit, then asks once. No user and no password is ever tried. */
function speak(host: string, port: number, ask: Buffer, signal: AbortSignal): Promise<Spoken> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(null);
    const socket = connect(host.startsWith("/") ? { path: `${host}/.s.PGSQL.${port}` } : { host, port });
    let asked = false;
    const end = (spoken: Spoken) => {
      clearTimeout(late);
      signal.removeEventListener("abort", stop);
      socket.destroy();
      resolve(spoken);
    };
    const stop = () => end(null);
    let late = setTimeout(stop, ANSWER_MS);
    signal.addEventListener("abort", stop, { once: true });
    socket.on("error", stop);
    socket.on("close", stop);
    socket.on("connect", () => {
      clearTimeout(late);
      late = setTimeout(() => {
        asked = true;
        socket.write(ask);
        late = setTimeout(stop, ANSWER_MS);
      }, LISTEN_MS);
    });
    socket.on("data", (data: Buffer) => end({ at: asked ? "answer" : "first", data }));
  });
}

/** Which kind of database answers there. Null = none the app can open. */
export async function helloOf(host: string, port: number, signal: AbortSignal): Promise<DbKind | null> {
  const orders: Buffer[] = port >= 1433 && port <= 1439 ? [SQLSERVER, POSTGRES] : [POSTGRES, SQLSERVER];
  for (const ask of orders) {
    const spoken = await speak(host, port, ask, signal);
    if (spoken?.at === "first") return isMysql(spoken.data) ? "mysql" : null;
    if (spoken === null) continue;
    const { data } = spoken;
    if (ask === POSTGRES && data.length === 1 && (data[0] === 0x53 || data[0] === 0x4e)) return "postgres";
    if (ask === SQLSERVER && data.length > 8 && data[0] === 4 && data[1] === 1 && data.readUInt16BE(2) === data.length && data[8] === 0) return "sqlserver";
  }
  return null;
}
/** Its version, or that it takes nobody just now. */
const isMysql = (data: Buffer) => data.length > 6 && data[3] === 0 && data.readUIntLE(0, 3) + 4 <= data.length && ((data[4] === 10 && data.indexOf(0, 5) > 5) || data[4] === 255);
