import type { DevicesView } from "../../../shared/link.ts";
import { clock } from "../../../shared/clock.ts";
import { dayText } from "./day.ts";

/** This page is open on a phone or another computer, not on the one Z7 Code runs on. */
export const isAway = (host: string): boolean => !/^(127\.0\.0\.1|\[::1\]|localhost)$/.test(host);
export const onDevice = (): boolean => isAway(location.hostname);
/** The page is open in the Android app (android/), which says so. */
export const inPhoneApp = (): boolean => navigator.userAgent.includes("Z7CodeApp");

/** Made by .github/workflows/android.yml. While the project is private, GitHub gives it only to those who can see the project. */
export const APK = "https://github.com/zohaib3249/z7-code/releases/latest/download/z7-code.apk";

/** What stands in the way of a device, and what the user does about it. */
export function wayText(v: Pick<DevicesView, "state" | "problem">): { title: string; about: string; bad: boolean } {
  switch (v.state) {
    case "sign-in":
      return { title: "Sign in to Tailscale", about: "It opens in your browser. Use the account the phone is signed in with. Z7 Code then is a device of its own in your private network.", bad: true };
    case "approve":
      return { title: "Your network has to let Z7 Code in", about: "In the Tailscale admin console, approve the device “z7-code”. If somebody else runs your network, ask them. This page goes on by itself.", bad: true };
    case "names-off":
      return { title: "Switch on HTTPS in Tailscale", about: "Without it the connection to your phone can’t be secured, so nothing is opened. In the admin console, on the page DNS: switch on MagicDNS, then Enable HTTPS. The names of your network and of this device then stand in a public list of certificates; what you do here does not.", bad: true };
    case "certificate":
      return { title: "Getting a certificate for your address…", about: "Only the first time. It can take a few minutes.", bad: false };
    case "problem":
      return { title: "Your devices can’t connect now", about: v.problem ?? "Switch this off and on again.", bad: true };
    default:
      return { title: "Connecting to Tailscale…", about: "This takes a few seconds.", bad: false };
  }
}

export function seenText(d: { here: boolean; seenAt: string }, now = new Date()): string {
  return d.here ? "Connected now" : `Last here ${dayText(d.seenAt, now)} at ${clock(d.seenAt)}`;
}

/** "4:05", or null when it is over. */
export function leftText(until: string, now: number): string | null {
  const s = Math.ceil((Date.parse(until) - now) / 1000);
  return s <= 0 ? null : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
