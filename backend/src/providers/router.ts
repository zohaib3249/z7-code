import { providerOf } from "../../../shared/providers.ts";
import type { Provider, ProviderSession, SessionOptions } from "./types.ts";

/** One provider for the rest of the app: the chat's model says which program it is. */
export class ProviderRouter implements Provider {
  readonly id = "claude";
  private readonly claude: Provider;
  private readonly others: Provider;

  constructor(claude: Provider, others: Provider) {
    this.claude = claude;
    this.others = others;
  }

  sessionKey(opts: SessionOptions): string {
    return this.of(opts).sessionKey(opts);
  }

  openSession(opts: SessionOptions, signal?: AbortSignal): Promise<ProviderSession> {
    return this.of(opts).openSession(opts, signal);
  }

  private of({ model }: SessionOptions): Provider {
    return providerOf(model.model) === "claude" ? this.claude : this.others;
  }
}
