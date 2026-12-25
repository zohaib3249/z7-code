# Build: while you write the page, for what is easily forgotten

**Structure**
- Real elements: `button` for doing, `a` for going, `label` for each field, `table` for tables, headings in order. Then the keyboard works by itself.
- Grid and flex with `gap`; no fixed heights for text. In flex and grid a child with long text needs `min-width: 0`.
- Works from 360 px. Wide tables scroll in their own box, never the whole page. Respect the safe areas of phones. `dvh`, not `vh`, for full height.
- Colours by their role from the theme, never a loose hex value. Then light and dark both work. Set `color-scheme`.

**Every state has a look**: normal, hover, pressed, focus from the keyboard, off, busy, chosen, wrong. And for everything that loads: first time, again, empty, failed with a way to try again, one, very many, very long names.

**Forms**
- The label is always seen; the example in the field is no label. Right type, `inputmode` and `autocomplete`. Text at least 16 px on phones, or they zoom in. Pasting is allowed.
- Say what is wrong beside the field, after leaving it and not while typing; on sending go to the first wrong one. Keep what they typed, always.
- The button stays usable until it is sent, then shows that it works and can't send twice.
- Deleting: a way to undo, or a question that names what will be gone.

**Feel**
- Something answers within a tenth of a second. No loading sign for what takes less than a third of a second.
- Room for what comes later (pictures with width and height, a skeleton the size of the content), so nothing jumps.
- Movement only explains: 150 to 250 ms, `transform` and `opacity`, can be interrupted, and off with `prefers-reduced-motion`.
- Tabs, filters, page and what is open stand in the address, so back, reload and sharing work.
- A list with more than a few hundred rows shows only those in view.

**Reach**
- Text 4.5 : 1 against its ground, large text and edges of controls 3 : 1. Never colour alone.
- A focus ring that is seen. Focus goes into a dialog, stays there, and comes back. Escape closes.
- Icon buttons have a name. Things to tap are 44 px, or 24 px with room around. Nothing only on hover.
- What changes by itself is told politely (`aria-live`).

**Small things that show care**: numbers in columns with `tabular-nums` and to the right; dates, money and numbers through `Intl`; `text-wrap: balance` for headings; "…" and real quotes; no break between number and unit.
