import JSZip from "jszip";

export interface Slide {
  lines: string[];
  /** As addresses with the picture in them. */
  pictures: string[];
}
const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp" };
const MOST = 40 * 1024 * 1024;

/** The words and pictures of a presentation, in the order of its slides. */
export async function slidesOf(bytes: ArrayBuffer): Promise<Slide[]> {
  const zip = await JSZip.loadAsync(bytes);
  const xml = async (path: string) => {
    const text = await zip.file(path)?.async("text");
    return text === undefined ? null : new DOMParser().parseFromString(text, "application/xml");
  };
  const targets = async (path: string) => new Map([...((await xml(path))?.getElementsByTagName("Relationship") ?? [])].map((r) => [r.getAttribute("Id")!, r.getAttribute("Target") ?? ""]));
  const order = await targets("ppt/_rels/presentation.xml.rels");
  const ids = [...((await xml("ppt/presentation.xml"))?.getElementsByTagName("p:sldId") ?? [])];
  if (ids.length === 0 && !zip.file("ppt/presentation.xml")) throw new Error("no presentation");
  let left = MOST;
  const out: Slide[] = [];
  for (const id of ids) {
    const path = `ppt/${(order.get(id.getAttribute("r:id") ?? "") ?? "").replace(/^\/?(ppt\/)?/, "")}`;
    const slide = await xml(path);
    if (!slide) continue;
    const lines = [...slide.getElementsByTagName("a:p")].map((p) => [...p.getElementsByTagName("a:t")].map((t) => t.textContent).join("").trim()).filter(Boolean);
    const own = await targets(path.replace(/([^/]+)$/, "_rels/$1.rels"));
    const pictures: string[] = [];
    for (const blip of slide.getElementsByTagName("a:blip")) {
      const file = (own.get(blip.getAttribute("r:embed") ?? "") ?? "").replace(/^\.\.\//, "ppt/").replace(/^\//, "");
      const type = TYPES[file.split(".").at(-1)!.toLowerCase()];
      const data = type ? await zip.file(file)?.async("base64") : undefined;
      if (data === undefined || (left -= data.length) < 0) continue;
      pictures.push(`data:${type};base64,${data}`);
    }
    out.push({ lines, pictures });
  }
  return out;
}
