// Models the user reaches with an API key or that run on a computer of theirs. Types and the services everybody knows, for both sides.

/** The way a service is talked to. "compatible" = like OpenAI's older way, which nearly all others copied. */
export const API_KINDS = { compatible: "Like OpenAI (most services)", openai: "OpenAI’s newer way (Responses)", anthropic: "Like Anthropic", google: "Like Google Gemini" } as const;
export type ApiKind = keyof typeof API_KINDS;

export interface KnownService {
  id: string;
  name: string;
  kind: ApiKind;
  /** Empty = the user types it. */
  url: string;
  /** "no" = usually none is needed; one can be given all the same. */
  key: "yes" | "no";
  /** Where the user gets a key. */
  keys?: string;
  /** What to do so that it works, in plain words. */
  note?: string;
}

const HERE = (name: string) => `${name} has to be running on this computer.`;

/** Their addresses answered on 24 Dec 2026; NVIDIA, Qwen and Hugging Face on 2 Jan 2027. */
export const SERVICES: readonly KnownService[] = [
  { id: "openai", name: "OpenAI", kind: "openai", url: "https://api.openai.com/v1", key: "yes", keys: "https://platform.openai.com/api-keys" },
  { id: "anthropic", name: "Anthropic", kind: "anthropic", url: "https://api.anthropic.com/v1", key: "yes", keys: "https://console.anthropic.com/settings/keys" },
  { id: "google", name: "Google Gemini API", kind: "google", url: "https://generativelanguage.googleapis.com/v1beta", key: "yes", keys: "https://aistudio.google.com/apikey" },
  { id: "openrouter", name: "OpenRouter", kind: "compatible", url: "https://openrouter.ai/api/v1", key: "yes", keys: "https://openrouter.ai/keys" },
  { id: "ollama", name: "Ollama", kind: "compatible", url: "http://localhost:11434/v1", key: "no", note: `${HERE("Ollama")} Set its context length to 32k or more in its settings: with less it forgets the start of a chat.` },
  { id: "lmstudio", name: "LM Studio", kind: "compatible", url: "http://localhost:1234/v1", key: "no", note: `${HERE("LM Studio")} Turn on its server there, and load the model with a context length of 32k or more.` },
  { id: "llamacpp", name: "llama.cpp", kind: "compatible", url: "http://localhost:8080/v1", key: "no", note: `${HERE("llama-server")} Start it with --jinja, so its models can use tools.` },
  { id: "vllm", name: "vLLM", kind: "compatible", url: "http://localhost:8000/v1", key: "no", note: `${HERE("vLLM")} Start it with --enable-auto-tool-choice and the tool parser of your model, so it can use tools.` },
  { id: "xai", name: "xAI", kind: "compatible", url: "https://api.x.ai/v1", key: "yes", keys: "https://console.x.ai" },
  { id: "groq", name: "Groq", kind: "compatible", url: "https://api.groq.com/openai/v1", key: "yes", keys: "https://console.groq.com/keys" },
  { id: "deepseek", name: "DeepSeek", kind: "compatible", url: "https://api.deepseek.com/v1", key: "yes", keys: "https://platform.deepseek.com/api_keys" },
  { id: "mistral", name: "Mistral", kind: "compatible", url: "https://api.mistral.ai/v1", key: "yes", keys: "https://console.mistral.ai/api-keys" },
  { id: "together", name: "Together", kind: "compatible", url: "https://api.together.ai/v1", key: "yes", keys: "https://api.together.ai/settings/api-keys" },
  { id: "fireworks", name: "Fireworks", kind: "compatible", url: "https://api.fireworks.ai/inference/v1", key: "yes", keys: "https://app.fireworks.ai/settings/users/api-keys" },
  { id: "cerebras", name: "Cerebras", kind: "compatible", url: "https://api.cerebras.ai/v1", key: "yes", keys: "https://cloud.cerebras.ai" },
  { id: "perplexity", name: "Perplexity", kind: "openai", url: "https://api.perplexity.ai/v1", key: "yes", keys: "https://www.perplexity.ai/settings/api" },
  { id: "moonshot", name: "Moonshot (Kimi)", kind: "compatible", url: "https://api.moonshot.ai/v1", key: "yes", keys: "https://platform.moonshot.ai/console/api-keys" },
  { id: "zai", name: "Z.AI (GLM)", kind: "compatible", url: "https://api.z.ai/api/paas/v4", key: "yes", keys: "https://z.ai/manage-apikey/apikey-list" },
  { id: "nvidia", name: "NVIDIA (build.nvidia.com)", kind: "compatible", url: "https://integrate.api.nvidia.com/v1", key: "yes", keys: "https://build.nvidia.com/settings/api-keys" },
  { id: "qwen", name: "Qwen (Alibaba Cloud Model Studio)", kind: "compatible", url: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", key: "yes", keys: "https://modelstudio.console.alibabacloud.com/?tab=playground#/api-key", note: "In mainland China the address is https://dashscope.aliyuncs.com/compatible-mode/v1." },
  { id: "huggingface", name: "Hugging Face", kind: "compatible", url: "https://router.huggingface.co/v1", key: "yes", keys: "https://huggingface.co/settings/tokens" },
  { id: "azure", name: "Azure OpenAI", kind: "compatible", url: "", key: "yes", note: "The address looks like https://your-name.openai.azure.com/openai/v1. As models, type the names of your own deployments." },
  { id: "other", name: "Another one", kind: "compatible", url: "", key: "no", note: "Its address is in the instructions of the service, often called “base URL”." },
];
export const serviceOf = (id: string): KnownService => SERVICES.find((s) => s.id === id) ?? SERVICES.at(-1)!;

export interface ApiModel {
  /** As the service calls it. */
  id: string;
  /** How many tokens it takes in, and gives in one go. Left out = the service doesn't say. */
  context?: number;
  output?: number;
}

export interface ApiConnection {
  id: string;
  name: string;
  /** One of `SERVICES`. */
  service: string;
  kind: ApiKind;
  url: string;
  /** The key itself never comes to the page. */
  hasKey: boolean;
  on: boolean;
  models: readonly ApiModel[];
  /** What came out when it was last tried. */
  tested: { ok: boolean; message: string; at: string } | null;
}
/** What the user fills in. */
export interface ApiFields {
  name: string;
  service: string;
  kind: ApiKind;
  url: string;
  /** Null = the one that is saved, or none. */
  key: string | null;
}

/** All of them only for the page. The page hears "providers" when something changed. */
export interface ApiModelMethods {
  "api.list": { params: Record<string, never>; result: { connections: ApiConnection[] } };
  /** Asks the service which models it has, before anything is saved. `says` = why there is no list. */
  "api.models": { params: { id: string | null; fields: ApiFields }; result: { models: ApiModel[]; says: string | null } };
  "api.save": { params: { id: string | null; fields: ApiFields; models: ApiModel[] }; result: ApiConnection };
  "api.test": { params: { id: string }; result: ApiConnection };
  "api.turn": { params: { id: string; on: boolean }; result: ApiConnection };
  "api.remove": { params: { id: string }; result: Record<string, never> };
}
