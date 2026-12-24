declare module "monaco-editor/languages/definitions/*" {
  export const conf: import("monaco-editor").languages.LanguageConfiguration;
  export const language: import("monaco-editor").languages.IMonarchLanguage & { keywords: string[]; operators: string[] };
}
