import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import Markdown from "react-markdown";
import { renderToStaticMarkup } from "react-dom/server";
import { areAmounts, isAmount, withBreaks } from "./cells.ts";
import { markdownOptions } from "./markdown.ts";

test("amounts: numbers with a sign, a currency or a short unit; no dates, versions or sentences", () => {
  for (const yes of ["12", "€4.35", "~94.1 %", "-3", "1.8 d", "1,204.50 €", "120 /month", "0.5kg"]) assert.ok(isAmount(yes), yes);
  for (const no of ["3 days left", "step 1", "2026-12-14", "v1.2", "", "1.2.3-beta"]) assert.ok(!isAmount(no), no);
  assert.ok(areAmounts(["1", "–", "3"]) && !areAmounts(["–", ""]) && !areAmounts(["1", "none"]));
});
test("a long path may end a line after / and _, a word may not", () => {
  const html = (text: string) => renderToStaticMarkup(createElement("p", null, withBreaks(text)));
  assert.equal(html("orders/src/daily_totals_report.py"), "<p>orders/<wbr/>src/<wbr/>daily_<wbr/>totals_<wbr/>report.<wbr/>py</p>");
  assert.equal(html("OrderTotalsCalculator.close_day()"), "<p>Order<wbr/>Totals<wbr/>Calculator.<wbr/>close_<wbr/>day()</p>");
  assert.equal(html("short_name and incomprehensibilities"), "<p>short_name and incomprehensibilities</p>");
});
test("a table in Markdown gets a frame of its own, and its columns say what is in them", () => {
  const html = renderToStaticMarkup(createElement(Markdown, markdownOptions, `| Part | Price | About |\n|---|---|---|\n| Pot | €4.35 | ${"word ".repeat(20)}|\n| Seeds | 12 | small |`));
  assert.match(html, /<div class="table-frame"><table( class="few")?>/);
  assert.match(html, /<th class="number">Price<\/th>/);
  assert.match(html, /<td class="short">Pot<\/td>.*<td class="number">€4\.35<\/td>.*<td class="long">/s);
});
