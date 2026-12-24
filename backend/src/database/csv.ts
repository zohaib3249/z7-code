/** One field; null = nothing stood there, not even quotes. */
export type Field = string | null;

/** Reads CSV as it comes, in pieces of any size. */
export class CsvReader {
  private field = "";
  private quoted = false;
  private was = false;
  private row: Field[] = [];
  private last = "";
  private sign: string | null;
  constructor(sign: string | null = null) {
    this.sign = sign;
  }
  *read(text: string): Generator<Field[]> {
    if (this.sign === null) {
      const line = text.replace(/"(?:[^"]|"")*"/g, "").split(/\r?\n/, 1)[0]!;
      // What Excel writes in some countries, and what copying from a sheet gives.
      this.sign = [",", ";", "\t"].map((s) => ({ s, n: line.split(s).length })).sort((a, b) => b.n - a.n)[0]!.s;
      if (text.startsWith("﻿")) text = text.slice(1);
    }
    for (const c of text) {
      if (this.quoted) {
        if (this.last === '"') {
          this.last = "";
          if (c === '"') {
            this.field += '"';
            continue;
          }
          this.quoted = false;
        } else {
          if (c === '"') this.last = c;
          else this.field += c;
          continue;
        }
      }
      if (c === '"' && this.field === "" && !this.was) {
        this.quoted = true;
        this.was = true;
      } else if (c === this.sign) this.next();
      else if (c === "\n") {
        if (this.last === "\r") {
          this.last = "";
          continue;
        }
        yield* this.line();
      } else if (c === "\r") {
        yield* this.line();
        this.last = c;
        continue;
      } else this.field += c;
      this.last = "";
    }
  }
  *end(): Generator<Field[]> {
    if (this.field !== "" || this.was || this.row.length > 0) yield* this.line();
  }
  private next(): void {
    this.row.push(this.field === "" && !this.was ? null : this.field);
    this.field = "";
    this.was = false;
  }
  private *line(): Generator<Field[]> {
    const empty = this.row.length === 0 && this.field === "" && !this.was;
    this.next();
    const { row } = this;
    this.row = [];
    if (!empty) yield row;
  }
}

/** A sheet would run these as a formula. A text that begins like our mark gets one more, so that it comes back the same. */
const FORMULA = /^'*[=+\-@\t\r]/;
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
export function csvField(value: string | null): string {
  if (value === null) return "";
  const safe = FORMULA.test(value) && !NUMBER.test(value) ? `'${value}` : value;
  return safe === "" || /[",;\t\r\n]/.test(safe) || safe !== safe.trim() ? `"${safe.replaceAll('"', '""')}"` : safe;
}
/** The other way round. */
export const plainField = (value: Field): Field => (value !== null && /^'+[=+\-@\t\r]/.test(value) ? value.slice(1) : value);
