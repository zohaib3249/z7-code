import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { linesText, partOf, partWords, seconds } from "../../../shared/meeting.ts";
import { NOTES_AND_TRANSCRIPT } from "../test/fakeGoogle.ts";
import { docxText } from "./docx.ts";
import { ofName, readMeeting } from "./meeting.ts";

/** A zip with one file in it. `size` = what it claims to be. */
function zip(name: string, content: Buffer, size = content.length, flags = 0): Buffer {
  const data = deflateRawSync(content);
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0);
  head.writeUInt16LE(8, 8);
  head.writeUInt16LE(name.length, 26);
  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(flags, 8);
  entry.writeUInt16LE(8, 10);
  entry.writeUInt32LE(data.length, 20);
  entry.writeUInt32LE(size, 24);
  entry.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(30 + name.length + data.length, 16);
  return Buffer.concat([head, Buffer.from(name), data, entry, Buffer.from(name), end]);
}
const docx = (rows: string[]) => zip("word/document.xml", Buffer.from(`<?xml version="1.0"?><w:document><w:body>${rows.map((r) => `<w:p><w:pPr><w:tabs><w:tab w:val="left"/></w:tabs></w:pPr>${r}</w:p>`).join("")}</w:body></w:document>`));
const run = (text: string) => `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

test("a Google Doc of Meet with notes by Gemini: title, date, people, times; the notes stay, the rest around it goes", () => {
  const m = readMeeting("Report export, weekly - 2026_12_22 15_00 GMT+1 - Notes by Gemini.txt", Buffer.from(`﻿${NOTES_AND_TRANSCRIPT}`));
  assert.deepEqual([m.title, m.at, m.people], ["Report export, weekly", "2026-12-22T14:00:00.000Z", ["Priya S", "Omar Haddad", "Abdullah K"]]);
  assert.equal(
    linesText(m.lines.slice(0, 5)),
    `Summary
The team agreed to stream the CSV export and to keep its columns.
[00:00:00] Priya S: Good, everybody is here. The export of the weekly report stops after thirty seconds for big customers.
[00:00:00] Omar Haddad: We build the whole file in memory. I want to write it row by row instead. That is one day of work, maybe two.
[00:05:10] Abdullah K: Fine, but keep the columns: finance reads the file with a script.`,
  );
  assert.equal(m.lines.at(-1)!.text, "Thursday works. I also write the test for commas in names.");
});

test("the older Google Doc: attendees, somebody who speaks once, a colon that is no speaker; as .docx", () => {
  const rows = ["Sync (2026-12-22 at 15:00 GMT-7) - Transcript", "Attendees", "Ann Lee, Bo", "Transcript", "This editable transcript was computer generated and might contain errors. People can also change the text after it was created.", "Ann Lee: Q&amp;A first. ", "Next: we ship &lt;b&gt;", "Bo: OK", "00:05:00", "Ann Lee: Bye", "Meeting ended after 00:06:12 👋"];
  const m = readMeeting("download.docx", docx(rows.map((r) => (r.startsWith("Ann Lee: Q") ? run("Ann Lee: ") + run("Q&amp;A first.") : run(r)))));
  assert.deepEqual([m.at, m.people], ["2026-12-22T22:00:00.000Z", ["Ann Lee", "Bo"]]);
  assert.equal(linesText(m.lines), "Ann Lee: Q&A first. Next: we ship <b>\nBo: OK\n[00:05:00] Ann Lee: Bye");
});

test("subtitles, markdown and names above the text", () => {
  const vtt = "WEBVTT\n\nNOTE made by a tool\n\n1\n00:00:01.000 --> 00:00:03.000\n<v Ann Lee>Hello &amp; welcome</v>\n\n2\n00:00:03.500 --> 00:00:04.000\n<v Ann Lee>all</v>\n\n01:00:05.000 --> 01:00:06.000 align:start\nBo: Hi";
  assert.equal(linesText(readMeeting("a.vtt", Buffer.from(vtt)).lines), "[00:00:01] Ann Lee: Hello & welcome all\n[01:00:05] Bo: Hi");
  const srt = "1\r\n00:00:01,000 --> 00:00:03,000\r\nAnn: One\r\n\r\n2\r\n00:00:04,000 --> 00:00:05,000\r\nstill\r\n";
  assert.equal(linesText(readMeeting("a.srt", Buffer.from(srt)).lines), "[00:00:01] Ann: One\n[00:00:04] still");
  assert.equal(linesText(readMeeting("", "# Weekly\n\n**[00:01:02] Ann:** One\n\n**Bo** (00:02:00): Two").lines), "Weekly\n[00:01:02] Ann: One\n[00:02:00] Bo: Two");
  assert.equal(linesText(readMeeting("", "Ann Lee  0:05\nHello\nBo Hansen  0:09\nMeet at 10:30\nor later").lines), "[00:00:05] Ann Lee: Hello\n[00:00:09] Bo Hansen: Meet at 10:30 or later");
  // Only notes: nothing is lost and nobody is made up.
  assert.deepEqual(readMeeting("", "We talked about the export\nDecision: stream it").people, []);
  assert.throws(() => readMeeting("a.txt", Buffer.from("  \n")), /no text/);
  assert.throws(() => readMeeting("a.pdf", Buffer.from([0x25, 0x50, 0, 0xff])), /not a transcript/);
});

test("a long talk of one person becomes several lines, each with its own time", () => {
  const m = readMeeting("", Array.from({ length: 40 }, (_, i) => `[00:${String(i).padStart(2, "0")}:00] Ann: ${"word ".repeat(20)}`).join("\n"));
  assert.ok(m.lines.length > 3 && m.lines.every((l) => l.text.length < 1_000) && m.lines[1]!.t! > 0);
});

test("a bad .docx is refused: a bomb, also one that lies about its size, one with a password, a zip of something else, half a file", () => {
  const bomb = Buffer.alloc(60 * 1024 * 1024, 32);
  assert.throws(() => docxText(zip("word/document.xml", bomb)), /too big/);
  assert.throws(() => docxText(zip("word/document.xml", bomb, 1000)), /too big/);
  assert.throws(() => docxText(zip("word/document.xml", Buffer.from("x"), 1, 1)), /password/);
  assert.throws(() => docxText(zip("../../word/document.xml", Buffer.from("x"))), /not a Word file/);
  const good = docx([run("Ann: Hi")]);
  assert.throws(() => docxText(good.subarray(0, good.length - 30)), /can't be read/);
  const lost = Buffer.from(good);
  lost.writeUInt32LE(0xfffffff0, good.length - 6);
  assert.throws(() => docxText(lost), /can't be read/);
});

test("names of files, times and parts", () => {
  assert.deepEqual(ofName("Weekly (2026-12-22 at 15:00 GMT+5:30) – Transcript (1).docx"), { title: "Weekly", at: "2026-12-22T09:30:00.000Z", isTranscript: true });
  assert.deepEqual(ofName("notes.txt"), { title: "notes", at: null, isTranscript: false });
  assert.deepEqual(["1:15", "01:00:00", "5", "1:75", "x"].map(seconds), [75, 3600, 300, null, null]);
  const lines = [{ t: null, who: null, text: "note" }, { t: 10, who: "Ann", text: "a" }, { t: null, who: "Bo", text: "b" }, { t: 100, who: "Ann", text: "c" }];
  assert.deepEqual(partOf(lines, { people: ["Ann"], from: 0, to: 50 }).map((l) => l.text), ["a"]);
  assert.deepEqual(partOf(lines, { people: null, from: 10, to: null }).map((l) => l.text), ["a", "b", "c"]);
  assert.equal(partWords({ people: ["Ann"], from: 60, to: null }), "Ann, from 01:00");
});
