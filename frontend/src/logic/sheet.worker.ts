import { read, utils } from "xlsx";
import type { SheetData } from "./viewer.ts";

// Reads a spreadsheet beside the page: a big one takes seconds.

const MAX_ROWS = 100_000;
const MAX_COLUMNS = 1_000;
/** All cells of one sheet, empty ones too. */
const MAX_CELLS = 3_000_000;

self.onmessage = ({ data }: MessageEvent<{ bytes: ArrayBuffer } | { text: string }>) => {
  try {
    // In a CSV nothing is a number or a date: "007" and "1-2" stay as they are.
    const book = "text" in data ? read(data.text, { type: "string", raw: true }) : read(data.bytes, { type: "array", cellFormula: true, cellHTML: false, cellStyles: false });
    const sheets = book.SheetNames.map((name): SheetData => {
      const sheet = book.Sheets[name]!;
      if (!sheet["!ref"]) return { name, rows: [], formulas: {}, cut: 0 };
      const range = utils.decode_range(sheet["!ref"]);
      const columns = Math.min(range.e.c, MAX_COLUMNS - 1) + 1;
      const most = Math.min(MAX_ROWS, Math.floor(MAX_CELLS / columns));
      const all = range.e.r + 1;
      const rows = utils.sheet_to_json<string[]>(sheet, { header: 1, raw: false, defval: "", blankrows: true, range: { s: { r: 0, c: 0 }, e: { r: Math.min(all, most) - 1, c: columns - 1 } } });
      const formulas: Record<string, string> = {};
      if (!("text" in data)) for (const at of Object.keys(sheet)) {
        const f = at.startsWith("!") ? undefined : (sheet[at] as { f?: string }).f;
        if (f === undefined) continue;
        const { r, c } = utils.decode_cell(at);
        if (r < most && c < columns) formulas[`${r}:${c}`] = f;
      }
      // Sheets are often much larger than what is in them.
      let end = rows.length;
      while (end > 0 && rows[end - 1]!.every((v) => v === "")) end--;
      return { name, rows: rows.slice(0, end), formulas, cut: Math.max(0, all - most) };
    });
    self.postMessage({ sheets });
  } catch (err) {
    self.postMessage({ error: /password|encrypt/i.test(String(err)) ? "This file has a password. Open it in the program it was made with." : "This table can't be read. It may be damaged, or made by a program that writes it in its own way." });
  }
};
