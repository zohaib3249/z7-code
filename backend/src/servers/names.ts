import type { ServerFields } from "../../../shared/servers.ts";
import { AppError } from "../lib/errors.ts";

const no = (text: string) => new AppError("bad_request", text);

/** What goes on the command line of ssh can't look like an option of it, nor hold something a config line would read. */
export function checkServer(given: ServerFields): ServerFields {
  const text = (v: unknown, max = 300) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const signIn = given.signIn;
  if (signIn !== "password" && signIn !== "key" && signIn !== "computer") throw no("Choose how to sign in.");
  const host = text(given.host).replace(/^\[(.*)\]$/, "$1");
  const user = text(given.user);
  const key = signIn === "key" ? text(given.key, 4_000) : "";
  if (host === "") throw no("Write the host: a name like server.example.com, or an address.");
  if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,252}$/.test(host) && !/^[0-9a-fA-F:]{2,45}(%\w+)?$/.test(host)) throw no("This host is not written like a name or an address. Only the name goes here, without “ssh”, a user or a port.");
  if (user === "" && signIn !== "computer") throw no("Write the user to sign in as, like “ubuntu” or “root”.");
  if (user !== "" && !/^[A-Za-z0-9_][A-Za-z0-9._@\\+$-]{0,100}$/.test(user)) throw no("This is not the name of a user. Check how it is written.");
  if (!Number.isInteger(given.port) || given.port < 1 || given.port > 65_535) throw no("The port is a number from 1 to 65535. Usually it is 22.");
  if (signIn === "key" && key === "") throw no("Choose the key file.");
  if (key !== "" && !/^[~/]/.test(key)) throw no("Give the whole path of the key file, beginning with / or ~.");
  if (/[\p{C}"]/u.test(key)) throw no("The path of the key file has a letter in it that ssh can't read. Rename the file, then choose it again.");
  return { name: text(given.name, 100) || host, group: text(given.group, 60), host, port: given.port, user, signIn, key: key === "" ? null : key };
}

/** One word for a shell on the other side, whatever is in it. */
export const quoted = (word: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word) && !word.startsWith("=") ? word : `'${word.replaceAll("'", `'\\''`)}'`);

export function checkPath(path: unknown): string {
  if (typeof path !== "string" || !path.startsWith("/") || path.includes("\0") || path.length > 4_000) throw no("This is not a whole path on the server. It begins with /.");
  const parts: string[] = [];
  for (const p of path.split("/")) if (p === "..") parts.pop(); else if (p !== "" && p !== ".") parts.push(p);
  return `/${parts.join("/")}`;
}
export function checkFileName(name: string): string {
  if (name === "" || name === "." || name === ".." || /[/\0]/.test(name) || Buffer.byteLength(name) > 255) throw no("This can't be the name of a file. It needs at least one letter and has no / in it.");
  return name;
}
export const joined = (folder: string, name: string): string => `${folder === "/" ? "" : folder}/${name}`;
export const folderOf = (path: string): string => path.slice(0, path.lastIndexOf("/")) || "/";
export const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
