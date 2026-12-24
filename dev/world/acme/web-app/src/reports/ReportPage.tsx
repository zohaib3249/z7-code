import type { Row } from "../rows.ts";
import { money } from "../totals.ts";

/** The new report page, not used yet: `src/page.ts` still fills the old one. */
export function ReportPage({ rows, loading }: { rows: Row[]; loading: boolean }) {
  if (loading) return <p>Loading…</p>;
  return (
    <ul>
      {rows.map((r) => (
        <li key={`${r.customer} ${r.date}`}>
          {r.customer}: {money(r.total)}
        </li>
      ))}
    </ul>
  );
}
