import { SAMPLES } from "/src/rows.ts";
import { streak } from "/src/streak.ts";
import { money, total } from "/src/totals.ts";

const show = (id: string, text: string) => (document.getElementById(id)!.textContent = text);

show("orders", String(SAMPLES.length));
show("total", money(total(SAMPLES)));
show("streak", String(streak([true, true, true, false])));
for (const r of SAMPLES) {
  const line = document.getElementById("rows")!.appendChild(document.createElement("tr"));
  for (const text of [r.customer, r.date, money(r.total)]) line.appendChild(document.createElement("td")).textContent = text;
}
