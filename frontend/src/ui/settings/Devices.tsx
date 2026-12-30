import { useMemo, useState, type FormEvent } from "react";
import type { DeviceRow, DevicesView } from "../../../../shared/link.ts";
import { APK, inPhoneApp, leftText, onDevice, seenText, wayText } from "../../logic/devices.ts";
import { plainError } from "../../logic/errors.ts";
import { qrCode } from "../../logic/qr.ts";
import { HREF } from "../../logic/route.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, Link, Menu, Pill, Switch, TextField } from "../bits.tsx";
import { Confirm } from "../Confirm.tsx";
import { useAction, useAnswer, useNow } from "../hooks.ts";
import { Row, Section } from "./bits.tsx";

const TITLE = "Use Z7 Code from my devices";
const outside = "text-accent underline";
const asButton = "inline-flex min-h-8 items-center rounded-md bg-main px-3 text-sm font-medium text-on-main hover:brightness-110 pointer-coarse:min-h-10";
const NAMES_PAGE = "https://login.tailscale.com/admin/dns";
const DEVICES_PAGE = "https://login.tailscale.com/admin/machines";

/** The phone and other devices of the user. All of it only works at the computer itself. */
export function DevicesSection({ client }: { client: WsClient }) {
  const away = onDevice();
  const { data: v, error } = useAnswer(client, "devices.get", away ? null : {}, ["devices"]);
  const act = useAction({ again: true });
  const [leaving, setLeaving] = useState(false);
  const busy = act.phase !== "ready";
  if (away) {
    return (
      <Section title="Phone and other devices" alone>
        <Row title="This is set at the computer" about="Open Z7 Code on the computer it runs on to add or remove a device. That way a lost phone can’t let in others." />
        {inPhoneApp() && (
          <Row title="Connect to another computer" about="This phone is connected to one computer at a time. Scan the QR code of the other one.">
            <a className={asButton} href="z7-code://scan">Scan the QR code</a>
          </Row>
        )}
      </Section>
    );
  }
  if (!v) return <Section title="Phone and other devices" alone><Row title={error ? "It could not be read" : "Loading…"} below={<ErrorText>{error}</ErrorText>} /></Section>;
  return (
    <>
      <Section title="Phone and other devices" alone>
        <Row
          title="How it works"
          about={
            <>
              Your devices meet in a private network of your own, Tailscale. Sign in to it with the same account on all of them. The Android app of Z7 Code and this computer need nothing else. An iPhone or another computer needs the <a className={outside} href="https://tailscale.com/download" target="_blank" rel="noreferrer">Tailscale app</a>.
            </>
          }
        />
        <Row title={TITLE} about="A connected device can do here what you can: read chats, allow commands, change files and use the terminal. Off ends every connection at once." below={<ErrorText>{act.error}</ErrorText>}>
          <Switch on={v.on} label={TITLE} disabled={busy} onChange={(on) => void act.run(() => client.request("devices.turn", { on }))} />
        </Row>
        {v.on && <Way v={v} />}
        {v.signedIn && (
          <Row title="Signed in to Tailscale" about="Sign out to use another account, or to take this computer out of your private network.">
            <Button onClick={() => setLeaving(true)}>Sign out</Button>
          </Row>
        )}
      </Section>
      {v.on && <GetApp />}
      {v.state === "ready" && <Connect client={client} v={v} />}
      {v.on && v.state !== "ready" && (
        <Section title="2. Connect">
          <Row title="The QR code for connecting comes here" about={<>One thing is still open, at the top of this page: <b className="font-medium text-ink">{wayText(v).title}</b></>} />
        </Section>
      )}
      {v.devices.length > 0 && (
        <Section title="Your devices" about="One that is not used for 60 days is removed by itself.">
          {v.devices.map((d) => <Device key={d.id} client={client} d={d} />)}
        </Section>
      )}
      {v.on && (
        <Section title="Good to know">
          <Row title="This computer has to be awake" about="Asleep, or with Z7 Code closed, it can’t be reached.">
            <Link href={HREF.computer} className="text-sm text-accent hover:underline">Keep it awake</Link>
          </Row>
          <Row title="An icon on the phone" about="The Android app has one. On an iPhone, open Share in the browser and pick “Add to Home Screen”. The iPhone takes that as a device of its own, so it needs a link and code once more." />
        </Section>
      )}
      {leaving && (
        <Confirm title="Sign out of Tailscale?" yes="Sign out" work={() => client.request("devices.leave", {})} onClose={() => setLeaving(false)}>
          None of your devices can open Z7 Code until you switch it on and sign in to Tailscale again. Your list of devices stays.
          {!v.on && " “z7-code” may still stand in the device list of your Tailscale account. You can remove it there."}
        </Confirm>
      )}
    </>
  );
}

/** What is missing, and the one step that helps. */
function Way({ v }: { v: DevicesView }) {
  const { title, about, bad } = wayText(v);
  const to = v.state === "sign-in" ? v.url : v.state === "names-off" ? NAMES_PAGE : v.state === "approve" ? DEVICES_PAGE : null;
  return (
    <div role="status">
      <Row title={v.state === "ready" ? "Address of this computer" : title} about={v.state === "ready" ? v.address : <span className={bad ? "text-ask" : ""}>{about}</span>}>
        {to !== null && (
          <a href={to} target="_blank" rel="noreferrer" className={asButton}>
            {v.state === "sign-in" ? "Sign in to Tailscale" : "Open the admin console"}
          </a>
        )}
        {v.state === "ready" && <Pill tone="good">Ready</Pill>}
      </Row>
    </div>
  );
}

/** The Android app. Its address is no secret and always the same. */
function GetApp() {
  return (
    <Section title="1. Get the app" about="For an Android phone, once. Skip this if it is installed, or if you use another device.">
      <div className="flex flex-wrap items-center gap-6 py-4">
        <Qr text={APK} label="QR code that downloads the Android app" />
        <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-3">
          <p>Scan this with the phone’s camera, open the download and install it. Android asks once if your browser may install apps.</p>
          <p className="text-sm text-quiet">
            If GitHub says “not found”: sign in to GitHub in the phone’s browser, with an account that can see this project, and scan again. Or <a className={outside} href={APK} target="_blank" rel="noreferrer">download the file here</a> and copy it to the phone.
          </p>
          <p className="text-sm text-quiet">Then open the app on the phone and sign in to Tailscale there.</p>
        </div>
      </div>
    </Section>
  );
}

function Connect({ client, v }: { client: WsClient; v: DevicesView }) {
  const act = useAction({ again: true });
  const make = () => void act.run(() => client.request("devices.invite", {}));
  return (
    <Section title="2. Connect">
      {v.invite ? (
        <Invite client={client} invite={v.invite} again={make} />
      ) : (
        <Row title="Make a link and a code" about={v.spoiled ? <span className="text-ask">{v.spoiled}</span> : "Both work once, for 5 minutes. Then you say yes here."} below={<ErrorText>{act.error}</ErrorText>}>
          <Button look="main" disabled={act.phase !== "ready"} onClick={make}>Connect a device</Button>
        </Row>
      )}
    </Section>
  );
}

function Invite({ client, invite, again }: { client: WsClient; invite: NonNullable<DevicesView["invite"]>; again: () => void }) {
  const left = leftText(invite.until, useNow(1000));
  const [copied, setCopied] = useState<string | null>(null);
  const copy = () =>
    void navigator.clipboard.writeText(invite.link).then(
      () => setCopied("Copied. Send it to your own device only."),
      () => setCopied("The browser did not allow copying. Mark the link and copy it."),
    );
  if (left === null) {
    return (
      <Row title="This link and code are over" about="They work for 5 minutes.">
        <Button look="main" onClick={again}>Make new ones</Button>
      </Row>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-6 py-4">
      <Qr text={invite.link} label="QR code with the link" />
      <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-3">
        <div>
          <p>Scan this in the Z7 Code app. On a device without it, use the camera or open the link</p>
          <p className="text-sm text-quiet [overflow-wrap:anywhere]">{invite.link}</p>
        </div>
        <div>
          <p>Type this code there</p>
          <p className="font-mono text-2xl tracking-widest" aria-label={invite.code.split("").join(" ")}>{invite.code}</p>
          <p className="text-sm text-quiet tabular-nums">{left} left</p>
        </div>
        <p>Say yes here when this page asks</p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={copy}>Copy link</Button>
          <Button look="quiet" onClick={() => void client.request("devices.uninvite", {}).catch(() => {})}>Cancel</Button>
        </div>
        <p role="status" className="text-sm text-quiet empty:hidden">{copied}</p>
      </div>
    </div>
  );
}

/** Always dark on light: cameras read it that way. */
function Qr({ text, label }: { text: string; label: string }) {
  const rows = useMemo(() => qrCode(text), [text]);
  if (!rows) return null;
  const path = rows.map((row, y) => row.map((dark, x) => (dark ? `M${x + 4} ${y + 4}h1v1h-1z` : "")).join("")).join("");
  const size = rows.length + 8;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className="size-52 shrink-0 rounded-md bg-white">
      <path d={path} className="fill-black" />
    </svg>
  );
}

function Device({ client, d }: { client: WsClient; d: DeviceRow }) {
  const [open, setOpen] = useState<"name" | "remove" | null>(null);
  return (
    <>
      <Row title={d.name} about={<span className={d.here ? "text-good" : ""}>{seenText(d)}</span>}>
        <Menu label={`More for ${d.name}`} className="pointer-coarse:size-10" items={[{ text: "Rename", onPick: () => setOpen("name") }, { text: "Remove", tone: "bad", onPick: () => setOpen("remove") }]} />
      </Row>
      {open === "name" && <Rename client={client} d={d} onClose={() => setOpen(null)} />}
      {open === "remove" && (
        <Confirm title={`Remove ${d.name}?`} yes="Remove" work={() => client.request("devices.remove", { id: d.id })} onClose={() => setOpen(null)}>
          It is cut off at once. To use it again you need a new link and code.
        </Confirm>
      )}
    </>
  );
}

function Rename({ client, d, onClose }: { client: WsClient; d: DeviceRow; onClose: () => void }) {
  const [name, setName] = useState(d.name);
  const [error, setError] = useState<string | null>(null);
  const save = (e: FormEvent) => {
    e.preventDefault();
    client.request("devices.rename", { id: d.id, name }).then(onClose, (err: unknown) => setError(plainError(err)));
  };
  return (
    <Dialog title="Rename the device" onClose={onClose}>
      <form onSubmit={save} className="flex flex-col gap-4 p-4">
        <label className="flex flex-col gap-1 text-sm">
          Name
          <TextField autoFocus maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button look="main" type="submit" disabled={name.trim() === ""}>Save</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** A device has the right link and code. Asked wherever the user is in the app, but only at the computer. */
export function DeviceAsks({ client }: { client: WsClient }) {
  const { data } = useAnswer(client, "devices.get", onDevice() ? null : {}, ["devices"]);
  return data?.ask ? <Asks key={data.ask.id} client={client} ask={data.ask} /> : null;
}

function Asks({ client, ask }: { client: WsClient; ask: NonNullable<DevicesView["ask"]> }) {
  const act = useAction({ again: true });
  const [gone, setGone] = useState(false);
  const left = leftText(ask.until, useNow(1000));
  const answer = (yes: boolean) =>
    void act.run(async () => {
      await client.request("devices.answer", { id: ask.id, yes });
      setGone(true);
    });
  if (gone || left === null) return null;
  return (
    <Dialog title="A device wants to connect" onClose={() => answer(false)}>
      <div className="flex flex-col gap-4 p-4">
        <p className="text-lg font-medium [overflow-wrap:anywhere]">{ask.name}</p>
        <p>Say yes only if this is your device and you just typed the code on it. It can then do here what you can, also use the terminal.</p>
        <ErrorText>{act.error}</ErrorText>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-sm text-quiet tabular-nums">{left} left to answer</span>
          <Button disabled={act.phase !== "ready"} onClick={() => answer(false)}>No</Button>
          <Button look="main" disabled={act.phase !== "ready"} onClick={() => answer(true)}>Yes, connect it</Button>
        </div>
      </div>
    </Dialog>
  );
}
