import assert from "node:assert/strict";
import { test } from "node:test";
import { readLinuxPower, readLinuxPressure } from "./computer.ts";
import { systemFor } from "./index.ts";

const [mac, windows, linux] = [systemFor("darwin"), systemFor("win32"), systemFor("linux")];

test("each system keeps itself awake its own way, until our process ends", () => {
  assert.deepEqual(mac.computer.stayAwake(true, 42), ["/usr/bin/caffeinate", ["-di", "-w", "42"]]);
  assert.deepEqual(mac.computer.stayAwake(false, 42), ["/usr/bin/caffeinate", ["-i", "-w", "42"]]);
  const [ps, args] = windows.computer.stayAwake(false, 42)!;
  assert.match(ps, /powershell\.exe$/i);
  assert.ok(args.includes("-EncodedCommand"));
  assert.match(Buffer.from(args.at(-1)!, "base64").toString("utf16le"), /Wait-Process -Id 42/);
  assert.deepEqual(linux.computer.stayAwake(true, 42), ["systemd-inhibit", ["--what=sleep:idle", "--who=Z7 Code", "--why=Agents are working", "--mode=block", "tail", "--pid=42", "-f", "/dev/null"]]);
  assert.equal(linux.computer.stayAwake(false, 42)![1][0], "--what=sleep");
});

test("what the user reads names their computer, and what to do on it", () => {
  assert.equal(mac.computer.called, "This Mac");
  assert.equal(windows.computer.calledLower, "this computer");
  assert.match(mac.computer.awakeFailed, /System Settings/);
  assert.match(windows.computer.awakeFailed, /power settings of Windows/);
  assert.match(linux.computer.awakeFailed, /automatic suspend/);
  assert.match(linux.computer.noLid, /Keep the lid open/);
});

test("the disk is added up by du, or file by file where there is none", () => {
  assert.deepEqual(mac.computer.diskUse("/d", "copies"), ["/usr/bin/du", ["-sk", "-I", "copies", "/d"]]);
  assert.deepEqual(linux.computer.diskUse("/d", "copies"), ["du", ["-sk", "--exclude=copies", "/d"]]);
  assert.deepEqual(linux.computer.diskUse("/d", null), ["du", ["-sk", "/d"]]);
  assert.equal(windows.computer.diskUse("C:\\d", "copies"), null);
});

test("Linux: batteries and cables from /sys", async () => {
  assert.deepEqual(readLinuxPower([{ type: "Mains\n", online: "0\n" }, { type: "Battery\n", status: "Discharging\n", capacity: "37\n" }], "low-power\n"), { percent: 37, onPower: false, lowPower: true });
  assert.deepEqual(readLinuxPower([{ type: "Mains", online: "1" }, { type: "Battery", status: "Not charging", capacity: "80" }], "balanced"), { percent: 80, onPower: true, lowPower: null });
  assert.deepEqual(readLinuxPower([{ type: "Battery", status: "Discharging", capacity: "50" }, { type: "Battery", status: "Discharging", capacity: "70" }], null), { percent: 60, onPower: false, lowPower: null });
  // A desktop, or a mouse that reports its own battery without a number.
  assert.equal(readLinuxPower([{ type: "Mains", online: "1" }], null), null);
  assert.equal(readLinuxPower([{ type: "Battery", status: "Discharging" }], null), null);
  const files = { "/sys/class/power_supply/BAT0/type": "Battery", "/sys/class/power_supply/BAT0/capacity": "12", "/sys/class/power_supply/BAT0/status": "Discharging" } as Record<string, string>;
  const fake = { read: (p: string) => files[p] ?? null, list: (f: string) => (f === "/sys/class/power_supply" ? ["BAT0"] : []) };
  assert.deepEqual(await linux.computer.power(async () => null, fake), { percent: 12, onPower: false, lowPower: null });
});

test("Linux: memory pressure from /proc/pressure/memory", async () => {
  const said = (some: number, full: number) => `some avg10=${some} avg60=0.00 avg300=0.00 total=1\nfull avg10=${full} avg60=0.00 avg300=0.00 total=1\n`;
  assert.equal(readLinuxPressure(said(0, 0)), 1);
  assert.equal(readLinuxPressure(said(14.2, 3)), 2);
  assert.equal(readLinuxPressure(said(40, 12.5)), 4);
  assert.equal(readLinuxPressure(""), null);
  assert.equal(await linux.computer.pressure(async () => null, { read: () => said(0, 0), list: () => [] }), 1);
  assert.equal(await windows.computer.pressure(async () => "1"), null);
});

test("a Mac reads pmset and sysctl as before", async () => {
  const asked: string[] = [];
  const read = async (command: string, args: string[]) => {
    asked.push([command, ...args].join(" "));
    if (command === "/usr/sbin/sysctl") return "2\n";
    return args[1] === "batt" ? "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t41%; discharging; present: true\n" : " lowpowermode 1\n";
  };
  assert.deepEqual(await mac.computer.power(read), { percent: 41, onPower: false, lowPower: true });
  assert.equal(await mac.computer.pressure(read), 2);
  assert.deepEqual(asked, ["/usr/bin/pmset -g batt", "/usr/bin/pmset -g", "/usr/sbin/sysctl -n kern.memorystatus_vm_pressure_level"]);
});
