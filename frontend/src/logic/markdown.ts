import { createElement, use, type ReactNode } from "react";
import type { Components, Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { tables, withBreaks } from "./cells.ts";
import { OpenPath, pathInText, picturePath } from "./paths.ts";

/** The address when it is a web page or a mail address; anything else is not made a link. */
export function safeLink(url: string): string | null {
  try {
    return ["http:", "https:", "mailto:"].includes(new URL(url).protocol) ? url : null;
  } catch {
    return null; // relative: it would point into this app
  }
}

function link(href: string | undefined, children: ReactNode): ReactNode {
  const safe = href ? safeLink(href) : null;
  return safe ? createElement("a", { href: safe, title: safe, target: "_blank", rel: "noopener noreferrer" }, children) : createElement("span", null, children);
}

/** `src/a.ts:12` in the text opens that file. A block of code has a class or several lines. */
const Code: Components["code"] = ({ children, className }) => {
  const open = use(OpenPath);
  const found = open && className === undefined && typeof children === "string" ? pathInText(children, open.folder) : null;
  const code = createElement("code", { className }, className === undefined && typeof children === "string" && !children.includes("\n") ? withBreaks(children) : children);
  return found ? createElement("button", { type: "button", title: `Open ${found.path} in Code`, className: "text-left text-accent underline-offset-2 hover:underline", onClick: () => open!.open(found.path, found.line) }, code) : code;
};

const components: Components = {
  code: Code,
  a: ({ href, children }) => link(href, children),
  // Loading a picture tells its server something, so the user decides by clicking.
  img: ({ src, alt }) => createElement(TextImage, { src: typeof src === "string" ? src : "", alt: alt ?? "" }),
};

/** One of the chat's own folder is shown. Any other only as a link. */
function TextImage({ src, alt }: { src: string; alt: string }): ReactNode {
  const open = use(OpenPath);
  const path = open?.picture ? picturePath(src, open.folder) : null;
  return path === null ? link(src, `Picture: ${alt || "no description"}`) : open!.picture!(path, alt || path.split("/").at(-1)!);
}

/** For Claude's text. HTML in it shows as plain text: no plugin that would render it may be added. */
export const markdownOptions: Options = {
  remarkPlugins: [remarkGfm],
  rehypePlugins: [tables],
  // TextImage looks at those of pictures itself.
  urlTransform: (url, key) => (key === "src" ? url : (safeLink(url) ?? "")),
  components,
};
