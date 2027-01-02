import { useEffect, useState } from "react";
import type { ThreadData } from "../../rpc/threadStore.ts";

const FRAMES = 20;
/** One from further back, that is only here because it is not finished, is not drawn. */
const has = (data: ThreadData | null, id: string) => data?.items.some((i) => i.id === id && i.position >= data.from) ?? false;

/** The message that was read last time: loads older ones until it is there. True = it is on its way. */
export function useBackTo(spot: string | null, data: ThreadData | null, live: boolean, older: () => Promise<void>): boolean {
  const [over, setOver] = useState(spot === null);
  const isHere = spot !== null && has(data, spot);
  const cursor = data === null || !live ? undefined : data.cursor;
  useEffect(() => {
    if (over || spot === null || cursor === undefined) return;
    if (isHere || cursor === null) return setOver(true);
    let left = false;
    older().catch(() => left || setOver(true));
    return () => {
      left = true;
    };
  }, [over, spot, isHere, cursor, older]);
  return !over && !isHere && cursor !== null;
}

/** Goes to the message named in the address, once: loads older ones until it is there, brings it to the middle and lights it up for a moment. */
export function useJump({ to, box, data, older, done }: { to: string | null; box: HTMLElement | null; data: ThreadData | null; older: () => Promise<void>; done: () => void }) {
  const isHere = to !== null && has(data, to);
  const cursor = data === null || data.cut ? undefined : data.cursor;
  useEffect(() => {
    if (to === null || box === null || cursor === undefined) return;
    if (!isHere) {
      if (cursor === null) return done();
      let left = false;
      older().catch(() => left || done());
      return () => {
        left = true;
      };
    }
    let frame = 0;
    let timer = 0;
    // It may stand in something that opens first, and the page itself goes to the newest message when it opens.
    const look = () => {
      const found = box.querySelector(`[data-item="${CSS.escape(to)}"]`);
      if ((!found || frame < 3) && frame++ < FRAMES) {
        timer = requestAnimationFrame(look);
        return;
      }
      if (found) {
        found.scrollIntoView({ block: "center", container: "nearest" } as ScrollIntoViewOptions);
        found.classList.add("found");
        setTimeout(() => found.classList.remove("found"), 2500);
      }
      done();
    };
    timer = requestAnimationFrame(look);
    return () => cancelAnimationFrame(timer);
  }, [to, box, isHere, cursor, older, done]);
}
