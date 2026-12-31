import { createOnigScanner, createOnigString, loadWASM } from "vscode-oniguruma";
import wasm from "vscode-oniguruma/release/onig.wasm?url";
import { INITIAL, parseRawGrammar, Registry, type StateStack } from "vscode-textmate";
import type { GrammarParts } from "../../../../shared/extensions.ts";
import { tokenOf } from "../../logic/extensionLook.ts";
import type { monaco } from "./monaco.ts";

let ready: Promise<void> | undefined;
/** A line this slow is left as it is from there on. */
const SLOW_MS = 200;

/** Reads language files of VS Code, and gives what colours a language here, by its scope. */
export async function tokensOf(grammars: readonly GrammarParts[]): Promise<(scope: string) => Promise<monaco.languages.TokensProvider | null>> {
  await (ready ??= fetch(wasm).then((r) => r.arrayBuffer()).then((data) => loadWASM({ data })));
  const registry = new Registry({
    onigLib: Promise.resolve({ createOnigScanner, createOnigString }),
    loadGrammar: async (scope) => {
      const one = grammars.find((g) => g.scope === scope);
      return one ? parseRawGrammar(one.text, one.json ? "x.json" : "x.plist") : null;
    },
    getInjections: (scope) => grammars.filter((g) => g.into.includes(scope)).map((g) => g.scope),
  });
  return async (scope) => {
    const grammar = await registry.loadGrammar(scope).catch((err: unknown) => (console.warn(`the language ${scope} could not be read`, err), null));
    if (!grammar) return null;
    return {
      getInitialState: () => INITIAL,
      tokenize(line, state) {
        const { tokens, ruleStack } = grammar.tokenizeLine(line, state as unknown as StateStack, SLOW_MS);
        return { tokens: tokens.map((t) => ({ startIndex: t.startIndex, scopes: tokenOf(t.scopes) })), endState: ruleStack };
      },
    };
  };
}
