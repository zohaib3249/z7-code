import { AppError } from "../../lib/errors.ts";

const bad = (what: string) => new AppError("bad_request", `${what} Check how it is written, or choose it from the list.`);

/** Cluster names can be nearly anything ("arn:aws:eks:…"), but never look like an option of kubectl. */
export function checkContext(name: string): string {
  if (typeof name !== "string" || !/^[^\s\p{C}-][^\p{C}]{0,500}$/u.test(name)) throw bad("This is not the name of a cluster.");
  return name;
}

export function checkNamespace(name: string): string {
  if (typeof name !== "string" || !/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/.test(name)) throw new AppError("bad_request", "This is not the name of a namespace: small letters, numbers and dashes only. Check how it is written.");
  return name;
}

/** Pods, services, secrets and so on. */
export function checkName(name: string): string {
  if (typeof name !== "string" || !/^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/.test(name)) throw bad("This is not a name in Kubernetes: those have small letters, numbers, dashes and dots only.");
  return name;
}

export function checkVariable(name: string): string {
  if (typeof name !== "string" || !/^[A-Za-z_.][-A-Za-z0-9_.]{0,252}$/.test(name)) throw bad("This is not the name of a variable: those have only letters, numbers, dots, dashes and _, like DB_USER.");
  return name;
}

/** It goes to a program in the pod, so only what a host name or address can be. */
export function checkHost(host: string): string {
  if (!/^[A-Za-z0-9_]([A-Za-z0-9._-]{0,251}[A-Za-z0-9.])?$/.test(host) && !/^[0-9a-fA-F:]{2,45}$/.test(host)) throw new AppError("bad_request", "The host of the database is not written like a host name or address. Check it in the connection, or choose another variable.");
  return host;
}
