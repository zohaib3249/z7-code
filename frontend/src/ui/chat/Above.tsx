import { useEffect, useRef, type ReactNode } from "react";

/** A box over the line it belongs to, or under it when there is no room. Closes with Escape and a press elsewhere. */
export function Above({ label, at, onClose, children }: { label: string; at: HTMLElement; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const closing = useRef(onClose);
  closing.current = onClose;
  useEffect(() => {
    const el = box.current!;
    el.showPopover();
    const from = at.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(from.left + from.width / 2 - el.offsetWidth / 2, innerWidth - el.offsetWidth - 8))}px`;
    // Over the line: the message box is below it.
    if (from.top > el.offsetHeight + 12) el.style.bottom = `${innerHeight - from.top + 6}px`;
    else el.style.top = `${from.bottom + 6}px`;
    el.focus();
    const away = (e: Event) => !el.contains(e.target as Node) && closing.current();
    document.addEventListener("pointerdown", away);
    window.addEventListener("resize", away);
    return () => {
      document.removeEventListener("pointerdown", away);
      window.removeEventListener("resize", away);
    };
  }, [at]);
  return (
    <div
      ref={box}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      popover="manual"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onClose();
        at.focus();
      }}
      className="fixed inset-auto m-0 w-[min(20rem,calc(100vw-16px))] rounded-lg border border-line bg-float p-4 text-sm text-ink shadow-float outline-none"
    >
      {children}
    </div>
  );
}
