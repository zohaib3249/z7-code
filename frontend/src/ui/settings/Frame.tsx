import type { ReactNode } from "react";
import { SETTINGS_PAGES, settingsHref, type SettingsPage } from "../../logic/settingsPages.ts";
import { goTo } from "../hooks.ts";
import { Select } from "../Select.tsx";

/** One page of Settings. On a phone, where the left bar is away, the others are picked here. */
export function SettingsFrame({ page, end, children }: { page: SettingsPage; /** At the end of the title. */ end?: ReactNode; children: ReactNode }) {
  const { title, about } = SETTINGS_PAGES.find((p) => p.id === page)!;
  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-[720px] flex-col gap-7 px-4 py-5 md:px-8 md:py-10">
        <div className="md:hidden">
          <Select aria-label="Page of Settings" className="w-full" value={page} options={SETTINGS_PAGES.map((p) => ({ value: p.id, label: p.title }))} onPick={(id) => goTo(settingsHref(id))} />
        </div>
        <header className="flex flex-wrap items-start gap-x-4 gap-y-3 px-1">
          <div className="min-w-0 flex-[1_1_280px]">
            <h1 className="text-xl font-medium">{title}</h1>
            <p className="text-quiet">{about}</p>
          </div>
          {end}
        </header>
        {children}
      </div>
    </div>
  );
}
