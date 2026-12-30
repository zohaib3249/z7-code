// The phone and other devices that use this computer through the user's private network (Tailscale). For both sides.

export type WayState =
  | "off"
  /** Signing in, or waiting for Tailscale to answer. */
  | "starting"
  /** The user has to sign in at `url`. */
  | "sign-in"
  /** An administrator of the network has to let this app in. */
  | "approve"
  /** The network gives out no HTTPS names. */
  | "names-off"
  /** It gets its first certificate. */
  | "certificate"
  | "ready"
  | "problem";

export interface DeviceRow {
  id: string;
  name: string;
  /** It has the page open now. */
  here: boolean;
  addedAt: string;
  seenAt: string;
}

export interface DevicesView {
  on: boolean;
  /** Z7 Code has a place in the user's network, also while this is off. */
  signedIn: boolean;
  state: WayState;
  /** What is wrong, in plain words. */
  problem: string | null;
  /** Where to sign in to Tailscale. */
  url: string | null;
  /** `https://z7-code.name.ts.net`, when it is ready. */
  address: string | null;
  /** For one new device. */
  invite: { link: string; code: string; until: string } | null;
  /** Why the last code is gone, when it was not used. */
  spoiled: string | null;
  /** It has the right link and code, and waits for the user's yes. */
  ask: { id: string; name: string; until: string } | null;
  devices: DeviceRow[];
}

/** All of them only at the computer itself: never for a device, an agent or another program. */
export interface DeviceMethods {
  "devices.get": { params: Record<string, never>; result: DevicesView };
  "devices.turn": { params: { on: boolean }; result: Record<string, never> };
  /** A new link and code; the ones before are worth nothing any more. */
  "devices.invite": { params: Record<string, never>; result: Record<string, never> };
  "devices.uninvite": { params: Record<string, never>; result: Record<string, never> };
  "devices.answer": { params: { id: string; yes: boolean }; result: Record<string, never> };
  "devices.rename": { params: { id: string; name: string }; result: Record<string, never> };
  /** Its connections end at once. */
  "devices.remove": { params: { id: string }; result: Record<string, never> };
  /** Takes this app out of the user's private network. */
  "devices.leave": { params: Record<string, never>; result: Record<string, never> };
}
