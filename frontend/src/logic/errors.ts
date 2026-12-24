import { RequestError } from "../rpc/socket.ts";

const UNEXPECTED_MESSAGE = "That did not work. Reload the page and try again.";

/** Only messages written for the user are shown; anything else is a bug and goes to the browser's log. */
export function plainError(err: unknown): string {
  if (err instanceof RequestError) return err.message;
  console.error(err);
  return UNEXPECTED_MESSAGE;
}
