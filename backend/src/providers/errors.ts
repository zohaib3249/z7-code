import type { TurnFailure } from "./types.ts";

/** Claude's process could not be started. `failure` is what the user sees. */
export class ProviderStartError extends Error {
  readonly failure: TurnFailure;
  constructor(failure: TurnFailure, options?: ErrorOptions) {
    super(failure.message, options);
    this.name = "ProviderStartError";
    this.failure = failure;
  }
}
