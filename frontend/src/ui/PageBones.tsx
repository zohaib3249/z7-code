import type { SettingsPage } from "../logic/settingsPages.ts";
import { Bones, PageBar } from "./bits.tsx";
import { SettingsFrame } from "./settings/Frame.tsx";

// A page before there is anything on it: the same while its file comes and while its first answer does.

export const SettingsBones = ({ page }: { page: SettingsPage }) => (
  <SettingsFrame page={page}>
    <Bones lines={6} className="px-1" />
  </SettingsFrame>
);
/** One with a row over its columns. */
export const BarBones = ({ title }: { title: string }) => (
  <>
    <PageBar title={title} />
    <Bones lines={6} className="max-w-[720px] p-5" />
  </>
);
