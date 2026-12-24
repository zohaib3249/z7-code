import { basename } from "node:path";

/** One program with its arguments, as the shell would start it. */
export interface Command {
  /** Quotes and escapes gone. The first one is the program, without its folder. */
  words: string[];
  /** Files it writes to with `>` or `>>`. */
  writes: string[];
  /** Files it reads with `<`. */
  reads: string[];
}

export interface CommandLine {
  commands: Command[];
  /** It starts something whose content isn't on the line: a script, a piece of Python. The checks can't see inside. */
  hidden: boolean;
  /** A text in quotes was itself read as a command (`eval '…'`, `sh -c '…'`). */
  nested?: boolean;
}

const MAX_DEPTH = 6;
const KEYWORDS = new Set(["if", "then", "else", "elif", "fi", "do", "done", "while", "until", "!", "{", "}", "time"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);
const INTERPRETERS = /^(python[\d.]*|node|deno|ruby|perl|php|osascript|make|just|tclsh|lua)$/;
const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/;
/** Programs that start the program behind them; the options that take a value. */
const WRAPPERS: Record<string, readonly string[]> = {
  sudo: ["-u", "-g", "-h", "-p", "-C", "-r", "-t"],
  doas: ["-u", "-C"],
  command: [],
  builtin: [],
  exec: ["-a"],
  nohup: [],
  nice: ["-n"],
  ionice: ["-c", "-n", "-p"],
  timeout: ["-s", "-k", "--signal", "--kill-after"],
  gtimeout: ["-s", "-k"],
  stdbuf: ["-i", "-o", "-e"],
  setsid: [],
  caffeinate: ["-t", "-w"],
  xargs: ["-I", "-n", "-P", "-L", "-d", "-s", "-E", "-a", "-J", "-R"],
  parallel: ["-j", "-a"],
  watch: ["-n", "-d"],
};

/** What a command line starts, looking into `sh -c`, `$( )`, pipes, `env`, `find -exec` and the like. */
export function readCommandLine(text: string): CommandLine {
  const out: CommandLine = { commands: [], hidden: false };
  read(text, out, 0);
  return out;
}

function read(text: string, out: CommandLine, depth: number): void {
  if (depth > MAX_DEPTH) {
    out.hidden = true;
    return;
  }
  const { commands, inner } = tokenize(text);
  for (const c of commands) {
    unwrap(c, out, depth);
    if (c.words.some((w) => /^(env|eval|watch|parallel)$/.test(program(w)) || SHELLS.has(program(w)))) out.nested = true;
  }
  for (const part of inner) read(part, out, depth + 1);
}

interface Raw extends Command {
  /** Text given on its input (`<<EOF`). */
  input: string | null;
}

function tokenize(source: string): { commands: Raw[]; inner: string[] } {
  const text = source.replace(/\\\r?\n/g, "");
  const commands: Raw[] = [];
  const inner: string[] = [];
  let now: Raw = { words: [], writes: [], reads: [], input: null };
  let word: string | null = null;
  let redirect: "write" | "read" | "skip" | "heredoc" | null = null;
  const heredocs: { end: string; command: Raw }[] = [];

  const endWord = () => {
    if (word === null) return;
    if (redirect === "write") now.writes.push(word);
    else if (redirect === "read") now.reads.push(word);
    else if (redirect === "heredoc") heredocs.push({ end: word.replace(/^-/, ""), command: now });
    else if (redirect === null) now.words.push(word);
    redirect = null;
    word = null;
  };
  const endCommand = () => {
    endWord();
    redirect = null;
    if (now.words.length > 0 || now.writes.length > 0 || now.reads.length > 0) commands.push(now);
    now = { words: [], writes: [], reads: [], input: null };
  };
  /** Text of a bracket that opens at `from`; returns where it ends. */
  const bracket = (from: number): number => {
    let depth = 0;
    let quote = "";
    for (let i = from; i < text.length; i++) {
      const ch = text[i]!;
      if (ch === "\\" && quote !== "'") i += 1;
      else if (quote) quote = ch === quote ? "" : quote;
      else if (ch === "'" || ch === '"') quote = ch;
      else if (ch === "(") depth += 1;
      else if (ch === ")" && --depth === 0) return i;
    }
    return text.length;
  };
  /** `$( )` or backticks at `i`; returns the last place used, or -1. */
  const substitution = (i: number): number => {
    if (text[i] === "`") {
      let end = i + 1;
      while (end < text.length && text[end] !== "`") end += text[end] === "\\" ? 2 : 1;
      inner.push(text.slice(i + 1, end).replace(/\\`/g, "`"));
      return end;
    }
    if (text[i] === "$" && text[i + 1] === "(" && text[i + 2] !== "(") {
      const end = bracket(i + 1);
      inner.push(text.slice(i + 2, end));
      return end;
    }
    return -1;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const sub = substitution(i);
    if (sub >= 0) {
      word = `${word ?? ""}$(…)`;
      i = sub;
    } else if (ch === "\\") {
      word = (word ?? "") + (text[i + 1] ?? "");
      i += 1;
    } else if (ch === "'") {
      const end = text.indexOf("'", i + 1);
      const stop = end < 0 ? text.length : end;
      word = (word ?? "") + text.slice(i + 1, stop);
      i = stop;
    } else if (ch === '"') {
      word ??= "";
      for (i += 1; i < text.length && text[i] !== '"'; i++) {
        const nested = substitution(i);
        if (nested >= 0) {
          word += "$(…)";
          i = nested;
        } else if (text[i] === "\\" && /["\\$`]/.test(text[i + 1] ?? "")) word += text[++i];
        else word += text[i];
      }
    } else if (ch === "#" && word === null) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i += 1;
    } else if (ch === "\n") {
      endCommand();
      for (const doc of heredocs.splice(0)) {
        const lines: string[] = [];
        while (i < text.length) {
          const end = text.indexOf("\n", i + 1);
          const line = text.slice(i + 1, end < 0 ? text.length : end);
          i = end < 0 ? text.length : end;
          if (line.trim() === doc.end) break;
          lines.push(line);
        }
        doc.command.input = lines.join("\n");
      }
    } else if (/\s/.test(ch)) endWord();
    else if ((ch === "<" || ch === ">") && text[i + 1] === "(") {
      const end = bracket(i + 1);
      inner.push(text.slice(i + 2, end));
      word = `${word ?? ""}<(…)`;
      i = end;
    } else if (ch === ">" || ch === "<" || (ch === "&" && text[i + 1] === ">")) {
      if (word !== null && /^\d+$/.test(word)) word = null; // `2>`
      endWord();
      const op = /^(&>>?|<<<|<<-?|<>|<|>>|>&|>\||>)/.exec(text.slice(i))![0];
      i += op.length - 1;
      redirect = op === ">&" && /^\s*[\d-]/.test(text.slice(i + 1)) ? "skip" : op.startsWith("<<<") ? "skip" : op.startsWith("<<") ? "heredoc" : op === "<" ? "read" : "write";
      if (op === "<" && text[i + 1] === "&") {
        redirect = "skip";
        i += 1;
      }
    } else if (ch === ";" || ch === "&" || ch === "|" || ch === "(" || ch === ")") endCommand();
    else word = (word ?? "") + ch;
  }
  endCommand();
  return { commands, inner };
}

function unwrap(raw: Raw, out: CommandLine, depth: number): void {
  let words = raw.words;
  const keep = (list: string[]) => out.commands.push({ words: [program(list[0]!), ...list.slice(1)], writes: raw.writes, reads: raw.reads });
  for (;;) {
    while (words.length > 0 && (KEYWORDS.has(words[0]!) || ASSIGNMENT.test(words[0]!))) words = words.slice(1);
    if (words.length === 0) {
      if (raw.writes.length > 0 || raw.reads.length > 0) out.commands.push({ words: [":"], writes: raw.writes, reads: raw.reads });
      return;
    }
    const name = program(words[0]!);
    if (name === "env") {
      const split = words.findIndex((w, i) => i > 0 && (w === "-S" || w.startsWith("--split-string")));
      if (split > 0) {
        read([words[split]!.includes("=") ? words[split]!.slice(words[split]!.indexOf("=") + 1) : "", ...words.slice(split + 1)].join(" "), out, depth + 1);
        return;
      }
      const rest = afterOptions(words, ["-u", "--unset", "-C", "--chdir", "-P"]);
      if (rest.filter((w) => !ASSIGNMENT.test(w)).length === 0) return void keep(words);
      words = rest;
      continue;
    }
    if (Object.hasOwn(WRAPPERS, name)) {
      const rest = afterOptions(words, WRAPPERS[name]!);
      // `timeout 5 git …`; `command -v git` only looks.
      const next = name.endsWith("timeout") ? rest.slice(1) : rest;
      if (next.length === 0 || (name === "command" && /^-[pvV]*[vV]/.test(words[1] ?? ""))) return void keep(words);
      if (name === "watch" || name === "parallel") {
        read(next.join(" "), out, depth + 1);
        return;
      }
      words = next;
      continue;
    }
    break;
  }
  const name = program(words[0]!);
  if (name === "eval") {
    read(words.slice(1).join(" "), out, depth + 1);
    return;
  }
  if (SHELLS.has(name)) {
    const at = words.findIndex((w, i) => i > 0 && /^-[a-z]*c[a-z]*$/i.test(w) && !w.startsWith("--"));
    const script = at > 0 ? words.slice(at + 1).find((w) => !w.startsWith("-")) : undefined;
    if (script !== undefined) read(script, out, depth + 1);
    else if (raw.input !== null) read(raw.input, out, depth + 1);
    else out.hidden = true;
    keep(words);
    return;
  }
  if (name === "find") {
    for (let i = 1; i < words.length; i++) {
      if (!/^-(exec|execdir|ok|okdir)$/.test(words[i]!)) continue;
      const end = words.findIndex((w, j) => j > i && (w === ";" || w === "+"));
      unwrap({ words: words.slice(i + 1, end < 0 ? words.length : end), writes: [], reads: [], input: null }, out, depth + 1);
    }
  }
  if (INTERPRETERS.test(name) || name === "source" || name === "." || /[$]/.test(words[0]!) || /^\.{0,2}\//.test(words[0]!) === true && !/^\/(usr\/|opt\/homebrew\/)?(local\/)?s?bin\//.test(words[0]!) || /\.(sh|py|js|mjs|ts|rb|pl)$/.test(name) || isPackageScript(name, words)) {
    if (words[1] !== "--version" && words[1] !== "-v") out.hidden = true;
  }
  keep(words);
}

const isPackageScript = (name: string, words: readonly string[]) => /^(npm|pnpm|yarn|bun)$/.test(name) && /^(run|test|start|exec|dlx|x)$/.test(words.slice(1).find((w) => !w.startsWith("-")) ?? "");
const program = (word: string) => basename(word).toLowerCase() || word;

/** The words behind a wrapper's own options. */
function afterOptions(words: readonly string[], withValue: readonly string[]): string[] {
  let i = 1;
  while (i < words.length && words[i]!.startsWith("-")) {
    if (words[i] === "--") return words.slice(i + 1);
    i += withValue.includes(words[i]!) ? 2 : 1;
  }
  return words.slice(i);
}

/**
 * The line without what stands in quotes and is only text there, so `grep 'a|x=1'` is not taken for a pipe. Text in
 * double quotes stays when the shell puts something into it. In doubt (no end, a text on its input) it is the whole line.
 */
export function unquoted(text: string): string {
  if (text.includes("<<")) return text;
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\\") {
      out += text.slice(i, i + 2);
      i += 1;
    } else if (ch === "'") {
      const end = text.indexOf("'", i + 1);
      // `$'…'` has its own rules.
      if (end < 0 || text[i - 1] === "$") return text;
      out += "''";
      i = end;
    } else if (ch === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"') {
        if (text[end] === "`" || /^\$[\w{([@*#?$!-]/.test(text.slice(end, end + 2))) return text;
        end += text[end] === "\\" ? 2 : 1;
      }
      if (end >= text.length) return text;
      out += '""';
      i = end;
    } else if (ch === "#" && /^$|[\s;|&()]/.test(text[i - 1] ?? "")) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i += 1;
    } else out += ch;
  }
  return out;
}
