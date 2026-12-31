// Material Icon Theme (MIT, docs/licences/material-icon-theme.txt), all of it in one file that is loaded beside the page.
import list from "material-icon-theme/dist/material-icons.json";
import type { IconSet } from "../../../logic/fileIcons.ts";

const files = import.meta.glob<string>("/node_modules/material-icon-theme/icons/*.svg", { query: "?raw", import: "default", eager: true });
const drawn = new Map<string, string>();

export const usualIcons: IconSet = {
  ...(list as Omit<IconSet, "picture">),
  picture(name) {
    const known = drawn.get(name);
    if (known) return known;
    const path = (list.iconDefinitions as Record<string, { iconPath: string } | undefined>)[name]?.iconPath;
    const svg = path && files[`/node_modules/material-icon-theme/icons/${path.split("/").at(-1)}`];
    if (!svg) return null;
    const address = `data:image/svg+xml,${encodeURIComponent(svg)}`;
    drawn.set(name, address);
    return address;
  },
};
