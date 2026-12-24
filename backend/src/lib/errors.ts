/** Error kinds a caller can act on. Same codes as the socket `WireError` (shared/protocol.ts). */
export type AppErrorCode = "bad_request" | "not_found" | "conflict" | "busy" | "internal";

/**
 * An expected failure with a message written for the user (plain words, says what to do next).
 * Anything else that is thrown is a bug: the socket layer logs it and sends a generic message.
 */
export class AppError extends Error {
  readonly code: AppErrorCode;
  constructor(code: AppErrorCode, message: string) {
    super(message);
    this.name = "AppError";
    this.code = code;
  }
}
