import type { ExtensionParts } from "../../../../shared/extensions.ts";
import { extras, forTheEditor, onExtras } from "../../logic/extensions.ts";
import { monaco } from "./monaco.ts";

// Snippets and languages of added extensions. The part that reads language files is loaded only when there is one.

/** Those the editor colours itself. A few of its names it only knows as the closest it has, so theirs may be taken. */
const KNOWN = new Set(monaco.languages.getLanguages().map((l) => l.id));
/** Names of VS Code that are others here. */
const SAME: Record<string, readonly string[]> = { javascriptreact: ["javascript"], typescriptreact: ["typescript"], shellscript: ["shell"], jsonc: ["json"], "vue-html": ["html"] };
const here = (language: string): readonly string[] => SAME[language] ?? [language];

let offs: monaco.IDisposable[] = [];
let was: readonly ExtensionParts[] = [];

function bring(): void {
  const { all } = extras();
  if (all.length === was.length && all.every((p, i) => p === was[i])) return;
  was = all;
  for (const off of offs.splice(0)) off.dispose();
  snippets(all);
  void languages(all);
}

function snippets(all: readonly ExtensionParts[]): void {
  const by = new Map<string, { prefix: string; body: string; about: string }[]>();
  for (const { row, snippets } of all)
    for (const { languages, list } of snippets) {
      const lines = list.flatMap((s) => s.prefix.map((prefix) => ({ prefix, body: s.body, about: `${s.about} (${row.title})` })));
      for (const id of new Set((languages.length > 0 ? languages : ["*"]).flatMap(here))) by.set(id, [...(by.get(id) ?? []), ...lines]);
    }
  // Two languages of VS Code may be one here, each with the same list.
  for (const [id, list] of by) by.set(id, [...new Map(list.map((s) => [`${s.prefix}\n${s.about}`, s])).values()]);
  for (const [language, list] of by)
    offs.push(
      monaco.languages.registerCompletionItemProvider(language, {
        provideCompletionItems(model, at) {
          const word = model.getWordUntilPosition(at);
          // Some begin with a sign, like "!" or "#".
          const before = model.getLineContent(at.lineNumber).slice(0, at.column - 1);
          const from = before.length - (/\S*$/.exec(before)?.[0].length ?? 0) + 1;
          const range = { startLineNumber: at.lineNumber, endLineNumber: at.lineNumber, startColumn: word.startColumn, endColumn: at.column };
          const typed = before.slice(from - 1);
          return {
            suggestions: list.map((s) => ({
              label: { label: s.prefix, description: s.about },
              kind: monaco.languages.CompletionItemKind.Snippet,
              insertText: s.body,
              insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
              documentation: { value: `\`\`\`\n${s.body.replace(/\$\{\d+:([^}]*)\}|\$\d+|\$\{\d+\}/g, "$1").replaceAll("```", "")}\n\`\`\`` },
              range: /^\W/.test(s.prefix) && typed !== "" && s.prefix.startsWith(typed) ? { ...range, startColumn: from } : range,
              sortText: `z${s.prefix}`,
            })),
          };
        },
      }),
    );
}

async function languages(all: readonly ExtensionParts[]): Promise<void> {
  const wanted = all.flatMap((p) => p.languages.map((l) => ({ ...l, grammar: p.grammars.find((g) => g.language === l.id) }))).filter((l) => l.grammar && !KNOWN.has(l.id));
  if (wanted.length === 0) return;
  const mine = was;
  const { tokensOf } = await import("./grammar.ts");
  const tokens = await tokensOf(all.flatMap((p) => p.grammars));
  if (mine !== was) return;
  for (const l of wanted) {
    monaco.languages.register({ id: l.id, extensions: l.endings, filenames: l.fileNames });
    offs.push(monaco.languages.setLanguageConfiguration(l.id, settingsOf(l.settings)));
    const provider = await tokens(l.grammar!.scope);
    if (mine !== was) return;
    if (provider) offs.push(monaco.languages.setTokensProvider(l.id, provider));
  }
  // Files that were open before.
  for (const model of monaco.editor.getModels()) {
    const name = model.uri.path.split("/").at(-1)!.toLowerCase();
    const l = wanted.find((l) => l.fileNames.some((n) => n.toLowerCase() === name) || l.endings.some((e) => name.endsWith(e.toLowerCase())));
    if (l && model.getLanguageId() !== l.id) monaco.editor.setModelLanguage(model, l.id);
  }
}

type Pair = [string, string];
const pairs = (v: unknown): Pair[] => (Array.isArray(v) ? v.flatMap((p: unknown): Pair[] => (Array.isArray(p) && typeof p[0] === "string" && typeof p[1] === "string" ? [[p[0], p[1]]] : typeof p === "object" && p !== null && "open" in p && "close" in p && typeof p.open === "string" && typeof p.close === "string" ? [[p.open, p.close]] : [])) : []);
/** Comments and brackets, so the keys for them work. */
function settingsOf(raw: Record<string, unknown> | null): monaco.languages.LanguageConfiguration {
  const said = (raw?.comments ?? {}) as { lineComment?: unknown; blockComment?: unknown };
  const line = typeof said.lineComment === "string" ? said.lineComment : typeof (said.lineComment as { comment?: unknown } | undefined)?.comment === "string" ? (said.lineComment as { comment: string }).comment : undefined;
  const block = pairs([said.blockComment])[0];
  const closing = (v: unknown) => pairs(v).map(([open, close]) => ({ open, close }));
  return { comments: { ...(line ? { lineComment: line } : {}), ...(block ? { blockComment: block } : {}) }, brackets: pairs(raw?.brackets), ...(raw?.autoClosingPairs ? { autoClosingPairs: closing(raw.autoClosingPairs) } : {}), ...(raw?.surroundingPairs ? { surroundingPairs: closing(raw.surroundingPairs) } : {}) };
}

onExtras(bring);
forTheEditor();
bring();
