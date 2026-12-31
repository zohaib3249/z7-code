import { useEffect, useState, type ComponentType } from "react";
import { shouldReload } from "../logic/oldPart.ts";
import { Blank, Button } from "./bits.tsx";

/**
 * A big part of the app that comes when it is needed, or before with `load`. Not React's own `lazy`: that one keeps
 * "Loading…" on the screen for a third of a second, also for what is here already. `page` = it is all of a page: `wait` is
 * its shape, and when its file is gone after an update the new app is opened there.
 */
export function later<P extends object>(get: () => Promise<ComponentType<P>>, page?: { wait: ComponentType<P> }): ComponentType<P> & { load: () => Promise<void> } {
  let here: ComponentType<P> | undefined;
  const load = async () => void (here ??= await get());
  function Later(props: P) {
    const [Part, setPart] = useState<ComponentType<P> | undefined>(() => here);
    useEffect(() => {
      if (Part) return;
      let gone = false;
      load().then(
        () => gone || setPart(() => here),
        async (err: unknown) => {
          console.error("a part of the app did not come", err);
          if (page && !gone && (await shouldReload(() => fetch("/", { cache: "no-store" }).then((r) => r.ok), sessionStorage, Date.now()))) {
            if (!gone) return location.reload();
          }
          if (!gone) setPart(() => NotLoaded);
        },
      );
      return () => void (gone = true);
    }, [Part]);
    if (Part) return <Part {...props} />;
    return page ? <page.wait {...props} /> : <Blank title="Loading…" />;
  }
  return Object.assign(Later, { load });
}

/** One after the other, whenever the browser has nothing else to do, so the first click on them does not wait. Gives back how to stop. */
export function inSpareTime(...loads: (() => Promise<unknown>)[]): () => void {
  let stopped = false;
  // Safari has no word for "idle".
  const idle = window.requestIdleCallback ?? ((fn: () => void) => setTimeout(fn, 500));
  const next = () => {
    const load = loads.shift();
    // One that did not come is asked for again by the click.
    if (load) idle(() => !stopped && void load().then(next, next));
  };
  next();
  return () => void (stopped = true);
}

const SOON_MS = 1_500;
let begun = false;
/** False while the app has just been opened: what nobody looks for then is asked after the page is there. */
export function useSoon(): boolean {
  const [soon, setSoon] = useState(begun);
  useEffect(() => {
    if (begun) return setSoon(true);
    const timer = setTimeout(() => setSoon((begun = true)), SOON_MS);
    return () => clearTimeout(timer);
  }, []);
  return soon;
}

function NotLoaded() {
  return (
    <Blank title="This part could not be loaded">
      <p className="text-quiet">Z7 Code may have been updated or restarted meanwhile. What you wrote is kept.</p>
      <Button onClick={() => location.reload()}>Reload the page</Button>
    </Blank>
  );
}
