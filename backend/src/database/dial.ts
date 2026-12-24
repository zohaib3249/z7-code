import type { DbFields } from "../../../shared/database.ts";
import { AppError } from "../lib/errors.ts";
import type { Address, Driver, Session } from "./driver.ts";

/** The database, or what is in front of it, only talks without encryption. Also one so old that its encryption is not understood any more. */
const ONLY_PLAIN = /does not support (?:SSL|secure)|did not negotiate encryption|HANDSHAKE_NO_SSL_SUPPORT|HANDSHAKE_SSL_ERROR|error establishing an SSL|before secure TLS connection|pg_hba\.conf[^\n]*(?:SSL encryption|SSL on)|\bEPROTO\b|ERR_SSL_|SSL routines|wrong version number|unsupported protocol|handshake failure/i;

const said = (err: unknown): string => {
  const e = err as { code?: unknown; message?: string; originalError?: { code?: unknown; message?: string } } | null;
  return [e?.code, e?.message, e?.originalError?.code, e?.originalError?.message].filter(Boolean).join(" ");
};

/**
 * Connects, encrypted when the database can do that. `auto` tries it encrypted and, only when that is the reason it
 * failed, once without. The address that worked comes back, so that later sessions go the same way at once.
 */
export async function dial(driver: Driver, at: Address, encrypt: DbFields["encrypt"]): Promise<{ session: Session; address: Address }> {
  const as = async (encrypt: Address["encrypt"]) => {
    const address = { ...at, encrypt };
    return { session: await driver.connect(address), address };
  };
  if (encrypt !== "auto" || driver.kind === "sqlite") return as(encrypt === "auto" ? "no" : encrypt);
  try {
    return await as("yes");
  } catch (first) {
    if (first instanceof AppError || !ONLY_PLAIN.test(said(first))) throw first;
    try {
      return await as("no");
    } catch (second) {
      // It wants encryption after all: what went wrong with that is the news.
      throw /no encryption|SSL off|insecure transport|requires encryption/i.test(said(second)) ? first : second;
    }
  }
}

/** Somebody on the way could read along: another computer, reached directly. */
export const isRemote = ({ host, tunnel }: Pick<Address, "host" | "tunnel">): boolean => tunnel === undefined && !/^(?:localhost|127\.[\d.]+|::1|\[::1\]|\/.*|)$/i.test(host);
