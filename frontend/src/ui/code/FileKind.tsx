import { fileKind } from "../../logic/fileKind.ts";
import { pictureOf } from "../../logic/fileIcons.ts";
import { Icon } from "../icons.tsx";
import { useIcons } from "./icons/now.ts";

/** What kind of file or folder it is, in the 16 px before its name: a picture in colour, or a grey sign where the user wants it plain. */
export function FileKind({ path, folder = false, open = false, className = "" }: { path: string; folder?: boolean; open?: boolean; className?: string }) {
  const { set, dark } = useIcons();
  const picture = set && pictureOf(set, { path, folder, open }, dark);
  const box = `flex size-4 shrink-0 items-center justify-center text-quiet ${className}`;
  if (picture)
    return (
      <span aria-hidden className={box}>
        <img src={picture} alt="" draggable={false} className="size-4 max-w-none" />
      </span>
    );
  if (folder)
    return (
      <span aria-hidden className={box}>
        <Icon name="folder" size={14} />
      </span>
    );
  const kind = fileKind(path);
  return (
    <span aria-hidden className={box}>
      {"icon" in kind ? <Icon name={kind.icon} size={14} /> : <span className="font-mono text-[9.5px] leading-none font-semibold tracking-tighter">{kind.sign}</span>}
    </span>
  );
}
