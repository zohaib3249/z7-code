import { useEffect } from "react";
import type { ThreadData } from "../../rpc/threadStore.ts";

const FRAMES = 20;

/** Goes to the message named in the address, once: loads older ones until it is there, brings it to the middle and lights it up for a moment. */
export function useJump({ to, box, data, older, done }: { to: string | null; box: HTMLElement | null; data: ThreadData | null; older: () => Promise<void>; done: () => void }) {
  const isHere = to !== null && (data?.items.some((i) => i.id === to) ?? false);
  const cursor = data === null ? undefined : data.cursor;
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
        found.scrollIntoView({ block: "center" });
        found.classList.add("found");
        setTimeout(() => found.classList.remove("found"), 2500);
      }
      done();
    };
    timer = requestAnimationFrame(look);
    return () => cancelAnimationFrame(timer);
  }, [to, box, isHere, cursor, older, done]);
}
