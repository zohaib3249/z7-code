import { useSyncExternalStore, type ReactNode } from "react";
import { COLOURS, coloursOf, CONTRASTS, CORNERS, getLook, isUsual, LETTERS, sample, setLook, SIZES, USUAL, WIDTHS, type ColoursId, type Look } from "../../logic/look.ts";
import { choices } from "../../logic/pick.ts";
import { getTheme, isDark, onTheme, setTheme, THEMES, type Theme } from "../../logic/theme.ts";
import { Button, Switch } from "../bits.tsx";
import { Icon } from "../icons.tsx";
import { Select } from "../Select.tsx";
import { Row, Section } from "./bits.tsx";

/** Everything about how the app looks. It counts at once, and only in this browser. */
export function AppearanceSection() {
  const theme = useSyncExternalStore(onTheme, getTheme);
  const dark = useSyncExternalStore(onTheme, isDark);
  const look = useSyncExternalStore(onTheme, getLook);
  const ids: ColoursId[] = [...(Object.keys(COLOURS) as ColoursId[]), "own"];
  return (
    <>
      <Section title="Light or dark">
        <div role="group" aria-label="Light or dark" className="grid grid-cols-3 gap-3 border-t border-line py-4">
          {(Object.keys(THEMES) as Theme[]).map((id) => (
            <Pick key={id} on={theme === id} name={THEMES[id]} onPick={() => setTheme(id)}>
              {id === "auto" ? (
                <span className="relative block">
                  <Small look={look} dark={false} />
                  <span className="absolute inset-0 [clip-path:polygon(100%_0,100%_100%,0_100%)]">
                    <Small look={look} dark />
                  </span>
                </span>
              ) : (
                <Small look={look} dark={id === "dark"} />
              )}
            </Pick>
          ))}
        </div>
      </Section>
      <Section title="Colours">
        <div role="group" aria-label="Colours" className="grid grid-cols-2 gap-3 border-t border-line py-4 sm:grid-cols-4">
          {ids.map((id) => (
            <Pick key={id} on={look.colours === id} name={coloursOf(id, look.hue).name} onPick={() => setLook({ colours: id })}>
              <Small look={{ ...look, colours: id }} dark={dark} />
            </Pick>
          ))}
        </div>
        {look.colours === "own" && (
          <Row title="Your colour" about="For buttons and links, with a touch of it in the background">
            <input type="range" aria-label="Your colour" min={0} max={360} step={5} value={look.hue} onChange={(e) => setLook({ hue: Number(e.target.value) })} className="hue w-full sm:w-56" />
          </Row>
        )}
        <Row title="Soft light" about="A glow at the top of a new chat and around the message box">
          <Switch on={look.glow} label="Soft light" onChange={(glow) => setLook({ glow })} />
        </Row>
        <Row title="Contrast" about="High makes lines and small text stronger">
          <Few name="Contrast" value={look.contrast} of={CONTRASTS} onPick={(contrast) => setLook({ contrast })} />
        </Row>
      </Section>
      <Section title="Text and shape">
        <Row title="Text size">
          <Few name="Text size" value={look.size} of={SIZES} onPick={(size) => setLook({ size })} />
        </Row>
        <Row title="Letters">
          <Select aria-label="Letters" className="text-sm" value={look.letters} onPick={(letters) => setLook({ letters })} options={choices(LETTERS)} />
        </Row>
        <Row title="Corners">
          <Few name="Corners" value={look.corners} of={CORNERS} onPick={(corners) => setLook({ corners })} />
        </Row>
        <Row title="Width of a chat" about="How wide messages get on a big screen">
          <Few name="Width of a chat" value={look.width} of={WIDTHS} onPick={(width) => setLook({ width })} />
        </Row>
        <Row title="Movement" about="Things slide and fade. Off when your computer asks for less movement">
          <Switch on={look.motion} label="Movement" onChange={(motion) => setLook({ motion })} />
        </Row>
      </Section>
      <div className="flex flex-wrap items-center justify-between gap-3 px-1 text-sm text-quiet">
        <p>Kept for this browser.</p>
        {(!isUsual(look) || theme !== "auto") && (
          <Button
            look="quiet"
            onClick={() => {
              setLook(USUAL);
              setTheme("auto");
            }}
          >
            Back to how it was at first
          </Button>
        )}
      </div>
    </>
  );
}

function Pick({ on, name, onPick, children }: { on: boolean; name: string; onPick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onPick} className="group flex min-w-0 flex-col gap-2 rounded-lg text-left text-sm">
      <span className={`block w-full overflow-hidden rounded-lg border transition-shadow ${on ? "border-main shadow-[0_0_0_2px_var(--color-main)]" : "border-line group-hover:border-quiet"}`}>{children}</span>
      <span className={`flex w-full items-center gap-1.5 px-0.5 ${on ? "" : "text-quiet group-hover:text-ink"}`}>
        <span className="truncate">{name}</span>
        {on && <Icon name="check" size={13} className="ml-auto shrink-0 text-accent" />}
      </span>
    </button>
  );
}

/** The app in small, in that look. */
function Small({ look, dark }: { look: Look; dark: boolean }) {
  const c = sample(coloursOf(look.colours, look.hue), dark);
  const line = (width: string, background = c.line) => <span className="block h-1 rounded-full" style={{ width, background }} />;
  return (
    <span aria-hidden className="flex h-20 w-full" style={{ background: c.page }}>
      <span className="flex w-[30%] flex-col gap-1.5 p-2" style={{ background: c.bar }}>
        <span className="block size-2 rounded-full" style={{ background: c.main }} />
        {line("90%")}
        {line("65%")}
        {line("80%")}
      </span>
      <span className="flex flex-1 flex-col gap-1.5 p-2" style={look.glow ? { backgroundImage: `radial-gradient(70% 70% at 50% -10%, color-mix(in oklab, ${c.main} 34%, transparent), transparent)` } : undefined}>
        <span className="ml-auto block h-2.5 w-[42%] rounded-sm" style={{ background: c.card }} />
        {line("75%")}
        {line("55%")}
        <span className="mt-auto flex h-5 items-center justify-end rounded-md px-1" style={{ background: c.card }}>
          <span className="block size-3 rounded-full" style={{ background: `linear-gradient(135deg, ${c.main}, ${c.second})` }} />
        </span>
      </span>
    </span>
  );
}

function Few<K extends string>({ name, value, of, onPick }: { name: string; value: K; of: Record<K, string>; onPick: (id: K) => void }) {
  return (
    <div role="group" aria-label={name} className="segments">
      {(Object.keys(of) as K[]).map((id) => (
        <button key={id} type="button" aria-pressed={value === id} onClick={() => onPick(id)}>
          {of[id]}
        </button>
      ))}
    </div>
  );
}
