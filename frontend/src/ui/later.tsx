import { useEffect, useState, type ComponentType } from "react";
import { Blank, Button } from "./bits.tsx";

/**
 * A big part of the app that comes when it is needed, or before with `load`. Not React's own `lazy`: that one keeps
 * "Loading…" on the screen for a third of a second, also for what is here already.
 */
export function later<P extends object>(get: () => Promise<ComponentType<P>>): ComponentType<P> & { load: () => Promise<void> } {
  let here: ComponentType<P> | undefined;
  const load = async () => void (here ??= await get());
  function Later(props: P) {
    const [Part, setPart] = useState<ComponentType<P> | undefined>(() => here);
    useEffect(() => {
      if (Part) return;
      let gone = false;
      load().then(
        () => gone || setPart(() => here),
        (err: unknown) => {
          console.error("a part of the app did not come", err);
          if (!gone) setPart(() => NotLoaded);
        },
      );
      return () => void (gone = true);
    }, [Part]);
    return Part ? <Part {...props} /> : <Blank title="Loading…" />;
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

function NotLoaded() {
  return (
    <Blank title="This part could not be loaded">
      <p className="text-quiet">Z7 Code may have been updated or restarted meanwhile. What you wrote is kept.</p>
      <Button onClick={() => location.reload()}>Reload the page</Button>
    </Blank>
  );
}
