import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { placesOf, readAddresses, readBattery, readLowPower, readWindowsPower, realSenses } from "./senses.ts";

const said = (from: string, line: string) => `Now drawing from '${from}'\n${line}`;

test("the battery as macOS tells it, and nothing where it says something else", () => {
  assert.deepEqual(readBattery(said("AC Power", " -InternalBattery-0 (id=22675555)\t19%; charging; 3:33 remaining present: true\n")), { percent: 19, onPower: true, lowPower: null });
  assert.deepEqual(readBattery(said("Battery Power", " -InternalBattery-0 (id=1)\t7%; discharging; (no estimate) present: true\n")), { percent: 7, onPower: false, lowPower: null });
  for (const odd of ["", "Now drawing from 'AC Power'\n", said("AC Power", " -InternalBattery-0 (id=1)\t300%; charged present: true"), said("UPS Power", " -InternalBattery-0 (id=1)\t50%; present: true"), said("AC Power", " -InternalBattery-0 (id=1)\t0%; present: false"), said("AC Power", " -Magic Mouse\t40%; discharging present: true"), "\u0000\u0001garbage 12%;"]) assert.equal(readBattery(odd), null, odd);
  assert.deepEqual([readLowPower(" lowpowermode         1\n"), readLowPower(" lowpowermode 0\n"), readLowPower("sleep 1")], [true, false, null]);
});

test("the battery as Windows tells it: on power, charging or not, and saving power only on battery", () => {
  const w = (batteries: unknown, saver: string | null = null) => JSON.stringify({ batteries, saver });
  assert.deepEqual(readWindowsPower(w([{ EstimatedChargeRemaining: 80, BatteryStatus: 2 }], "On")), { percent: 80, onPower: true, lowPower: null });
  assert.deepEqual(readWindowsPower(w([{ EstimatedChargeRemaining: 12, BatteryStatus: 1 }], "On")), { percent: 12, onPower: false, lowPower: true });
  assert.deepEqual(readWindowsPower(w([{ EstimatedChargeRemaining: 40, BatteryStatus: 1 }], "Disabled")), { percent: 40, onPower: false, lowPower: false });
  assert.deepEqual(readWindowsPower(w({ EstimatedChargeRemaining: 55, BatteryStatus: 6 })), { percent: 55, onPower: true, lowPower: null });
  assert.deepEqual(readWindowsPower(w([{ EstimatedChargeRemaining: 50, BatteryStatus: 1 }, { EstimatedChargeRemaining: 70, BatteryStatus: 1 }])), { percent: 60, onPower: false, lowPower: null });
  for (const odd of [null, "", "nonsense", w([]), w(null), w([{ EstimatedChargeRemaining: 300, BatteryStatus: 2 }])]) assert.equal(readWindowsPower(odd), null, String(odd));
});

test("only addresses a network gave count", () => {
  const a = (address: string, internal = false) => ({ address, internal }) as never;
  assert.equal(readAddresses({ lo0: [a("127.0.0.1", true)], awdl0: [a("fe80::1")], en0: [a("169.254.3.4")] }), "");
  assert.equal(readAddresses({ en0: [a("192.168.1.5"), a("fe80::2")], en1: undefined }), "192.168.1.5");
});

test("it is looked where Claude really is", () => {
  assert.deepEqual(placesOf({}), { claude: { host: "api.anthropic.com", port: 443 }, other: { host: "github.com", port: 443 } });
  assert.deepEqual(placesOf({ ANTHROPIC_BASE_URL: "https://claude.acme.test:8443/v1" }), { claude: { host: "claude.acme.test", port: 8443 }, other: null });
  assert.deepEqual(placesOf({ ANTHROPIC_BASE_URL: "https://x.test", HTTPS_PROXY: "proxy.acme.test:3128" }), { claude: { host: "proxy.acme.test", port: 3128 }, other: null });
  assert.deepEqual(placesOf({ CLAUDE_CODE_USE_BEDROCK: "1" }), { claude: null, other: null });
  assert.deepEqual(placesOf({ ANTHROPIC_BASE_URL: "::nonsense::" }).claude, null);
});

test("knocking on this computer", async () => {
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const { port } = server.address() as { port: number };
  assert.equal(await realSenses.reach({ host: "127.0.0.1", port }), true);
  await new Promise((r) => server.close(r));
  assert.equal(await realSenses.reach({ host: "127.0.0.1", port }), false);
  assert.equal(await realSenses.free("/no/such/folder"), null);
  assert.ok((await realSenses.free("/"))! > 0);
});
