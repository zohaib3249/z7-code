// The time of day as the computer shows it. The server reads that setting and tells the page: a browser only knows its own language.

let twelve = false;
export const clockIs = (hours12: boolean): void => {
  twelve = hours12;
};
export const isTwelve = (): boolean => twelve;

/** "19:35" or "7:35 pm". */
export function clock(at: string | number | Date): string {
  const d = new Date(at);
  return words(d.getHours(), d.getMinutes());
}
/** The same for a time that was set: "09:00". */
export function clockAt(time: string): string {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return words(h, m);
}
const two = (n: number) => String(n).padStart(2, "0");
const words = (h: number, m: number) => (twelve ? `${h % 12 || 12}:${two(m)} ${h < 12 ? "am" : "pm"}` : `${two(h)}:${two(m)}`);
