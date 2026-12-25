// The plans the made-up Claude shows, about the made-up repo web-app.

/** `more` = with one step on top, after something was asked for again. */
export const csvPlan = (more: boolean) => ({
  title: "Download reports as CSV",
  summary: "People copy the report into a spreadsheet by hand every Monday. A button on the reports page saves the rows as a file they can open there.",
  where: "The reports page shows the rows in src/reports/ReportPage.tsx. They come from the API as they are; there is no download anywhere yet.",
  decided: ["The file has only the rows on the page, because that is what people look at.", "Commas separate the columns. Semicolons were asked for by nobody."],
  repos: [
    { repo: "api-server", uses: "Sends the rows, src/reports.ts:3", state: "works", why: "nothing is asked of it that it does not send already" },
    { repo: "mobile-app", uses: "Shows the same report", state: "unchecked", why: "it is not on this computer" },
  ],
  before: [
    { text: "The page gets the rows and hands them to ReportPage", at: "src/page.ts:12" },
    { text: "While they load it shows only “Loading…”", at: "src/reports/ReportPage.tsx:6" },
    { text: "Then each row is a line: customer and total. To get them out, people select and copy the list", at: "src/reports/ReportPage.tsx:9" },
  ],
  after: [
    { text: "The page gets the rows and hands them to ReportPage, as today", at: "src/page.ts:12" },
    { text: "While they load the button is there, but can't be pressed", at: "src/reports/ReportPage.tsx" },
    { text: "A click turns the rows on the page into text with toCsv", at: "src/reports/csv.ts" },
    { text: "The browser saves it as report-2026-12-18.csv", at: "src/reports/ReportPage.tsx" },
  ],
  steps: [
    {
      title: "Turn rows into CSV",
      who: "coder",
      repo: "",
      follows: "",
      context: "Do it like money() in src/reports/format.ts:4: a plain function beside the page, without React. `Row` is { customer, date, total } from src/api.ts:9. The totals are cents. What the page shows now stays as it is.",
      details: "",
      done: "`npm test -- csv` passes with the three new cases.",
      files: [{ path: "src/reports/csv.ts", how: "new", changes: [{ part: "toCsv(rows)", what: "Gives one line for each row, with customer, date and total. A cell with a comma, a quote or a line break is put in quotes", code: 'export const toCsv = (rows: Row[]): string =>\n  [HEAD, ...rows.map((r) => [r.customer, r.date, money(r.total)])]\n    .map((cells) => cells.map(quoted).join(","))\n    .join("\\r\\n");' }] }],
    },
    {
      title: "Add the button",
      who: "coder",
      repo: "",
      follows: "coding-rules",
      context: "Step 1 made `toCsv(rows: Row[]): string`. The refresh button in src/page.ts:31 is the example for look and place. The list below must not move when the button appears.",
      details: "",
      done: "A click saves report-<today>.csv, and it opens with three columns. While the rows load the button can't be pressed.",
      files: [
        { path: "src/reports/ReportPage.tsx", how: "changed", changes: [{ part: "ReportPage", what: "Returned only the list. Now a button “Download CSV” stands above it, disabled while loading is true or rows is empty", code: "" }, { part: "save(rows)", what: "New: hands the text of toCsv to the browser as a file with today's date in its name", code: "" }] },
        { path: "src/page.css", how: "changed", changes: [{ part: ".report-head", what: "New: puts the button on the right of the title, below it on a phone", code: "" }] },
      ],
    },
    ...(more ? [{ title: "Say when it is saved", who: "coder", repo: "", follows: "", context: "`save(rows)` from step 2 is where the file is handed over.", details: "", done: "“Saved” shows after a click and is gone after five seconds.", files: [{ path: "src/reports/ReportPage.tsx", how: "changed", changes: [{ part: "save(rows)", what: "After the click a short line “Saved” stands under the button for five seconds", code: "" }] }] }] : []),
    { title: "Test it", who: "tester", repo: "", follows: "", context: "Written like src/reports/format.test.ts:1.", details: "", done: "`npm test` passes, the tests from before too.", files: [{ path: "src/reports/csv.test.ts", how: "new", changes: [{ part: "toCsv", what: "Holds the first three test cases below", code: "" }] }] },
  ],
  tests: [
    { title: "Two rows become three lines", kind: "new", setup: "Rows for Blue Door Bakery (129.50) and Nordic Tools (480.00)", action: "toCsv(rows)", expect: "The head and two lines, in the same order as on the page", file: "src/reports/csv.test.ts" },
    { title: "A comma in a name", kind: "edge", setup: "One row for “Harbour, Boats & Co”", action: "toCsv(rows)", expect: '"Harbour, Boats & Co" in quotes, so it stays one cell', file: "src/reports/csv.test.ts" },
    { title: "No rows", kind: "edge", setup: "An empty report", action: "Open the page", expect: "The button is there but can't be pressed", file: "src/reports/csv.test.ts" },
    { title: "The list looks as before", kind: "stays", setup: "The four sample rows", action: "Open the page at phone width and wide", expect: "Same lines, same totals, nothing scrolls sideways", file: "" },
  ],
  command: "npm test",
  risks: ["With more than 50,000 rows the page can stand still for a moment. The largest report today has 900."],
  open: more ? [] : ["Whether the file needs the tax number. Lena from accounting would know."],
});

export const SMALL_PLAN = {
  title: "The button says Download",
  summary: "The button says “Export”, and people did not know what that does.",
  where: "One text on the start page.",
  decided: [],
  repos: [],
  before: [{ text: "The button shows “Export”", at: "index.html:14" }],
  after: [{ text: "The button shows “Download”", at: "index.html:14" }],
  steps: [{ title: "Change the word", who: "coder", repo: "", follows: "", context: "The word stands only here; the id of the button is used in app.js:8 and stays.", details: "", done: "The page shows “Download”.", files: [{ path: "index.html", how: "changed", changes: [{ part: "button.loud", what: "The text “Export” becomes “Download”", code: "" }] }] }],
  tests: [{ title: "It still saves the file", kind: "stays", setup: "The page with the sample rows", action: "Press the button", expect: "The same file as before", file: "" }],
  command: "",
};
