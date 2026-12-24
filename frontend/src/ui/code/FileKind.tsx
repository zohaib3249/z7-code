import { fileKind } from "../../logic/fileKind.ts";
import { Icon } from "../icons.tsx";

/** What kind of file it is, in the 16 px before its name. Only grey: colours there would look like states. */
export function FileKind({ path, className = "" }: { path: string; className?: string }) {
  const kind = fileKind(path);
  return (
    <span aria-hidden className={`flex size-4 shrink-0 items-center justify-center text-quiet ${className}`}>
      {"icon" in kind ? <Icon name={kind.icon} size={14} /> : <span className="font-mono text-[9.5px] leading-none font-semibold tracking-tighter">{kind.sign}</span>}
    </span>
  );
}
