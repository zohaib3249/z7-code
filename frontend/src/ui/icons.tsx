import type { ReactNode } from "react";

/** Drawn for a 16 × 16 box, in the colour of the text around them. */
const SHAPES = {
  plus: <path d="M8 3v10M3 8h10" />,
  minus: <path d="M3 8h10" />,
  undo: <path d="M3 6h6.5a3.5 3.5 0 0 1 0 7H6M3 6l3-3M3 6l3 3" />,
  arrowDown: <path d="M8 3v10M4 9l4 4 4-4" />,
  close: <path d="m4 4 8 8M12 4l-8 8" />,
  check: <path d="m3 8.5 3.2 3L13 4.5" />,
  left: <path d="m10 4-4 4 4 4" />,
  right: <path d="m6 4 4 4-4 4" />,
  down: <path d="m4 6 4 4 4-4" />,
  up: <path d="M8 13V3M4 7l4-4 4 4" />,
  menu: <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />,
  more: <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth="2" />,
  refresh: <path d="M13 6.5A5.2 5.2 0 0 0 3.5 5M3 3v2.5h2.5M3 9.5A5.2 5.2 0 0 0 12.5 11M13 13v-2.5h-2.5" />,
  folder: <path d="M2.5 4h4l1.3 1.5h5.7v7h-11z" />,
  branch: (
    <>
      <circle cx="5" cy="4" r="1.6" />
      <circle cx="5" cy="12" r="1.6" />
      <circle cx="11" cy="5.5" r="1.6" />
      <path d="M5 5.6v4.8M11 7.1c0 2.4-6 1.4-6 3.3" />
    </>
  ),
  copy: <path d="M6 5.5h7v8H6zM10 5.5v-3H3v8h3" />,
  fork: (
    <>
      <circle cx="4.5" cy="3.8" r="1.6" />
      <circle cx="11.5" cy="3.8" r="1.6" />
      <circle cx="8" cy="12.2" r="1.6" />
      <path d="M4.5 5.4c0 2.8 3.5 2 3.5 5.2 0-3.2 3.5-2.4 3.5-5.2" />
    </>
  ),
  inbox: <path d="M2.5 9l2-6h7l2 6v4h-11zM2.5 9H6l1 1.5h2L10 9h3.5" />,
  review: (
    <>
      <path d="M1.5 8S4 3.8 8 3.8 14.5 8 14.5 8 12 12.2 8 12.2 1.5 8 1.5 8z" />
      <path d="m6 8.1 1.5 1.5L10.2 6.7" />
    </>
  ),
  flows: (
    <>
      <circle cx="3.5" cy="8" r="1.6" />
      <circle cx="12.5" cy="4" r="1.6" />
      <circle cx="12.5" cy="12" r="1.6" />
      <path d="M5 7.3 11 4.6M5 8.7l6 2.7" />
    </>
  ),
  book: <path d="M8 4c-1.5-1.2-3.3-1.5-5.5-1.5v10c2.2 0 4 .3 5.5 1.5 1.5-1.2 3.3-1.5 5.5-1.5v-10C11.3 2.5 9.5 2.8 8 4zm0 0v10" />,
  gear: (
    <g transform="scale(.6667)" strokeWidth="2.1">
      <path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915" />
      <circle cx="12" cy="12" r="3" />
    </g>
  ),
  file: <path d="M4 2.5h5l3 3v8H4zM9 2.5v3h3" />,
  newFile: <path d="M8.5 13.5H4v-11h5l3 3V8M9 2.5v3h3M12 10v4M10 12h4" />,
  newFolder: <path d="M8.5 12.5h-6V4h4l1.3 1.5h5.7V8M12 10v4M10 12h4" />,
  open: <path d="M7 3.5H3.5v9h9V9M9.5 2.5h4v4M13 3 7.5 8.5" />,
  split: <path d="M2.5 3.5h11v9h-11zM8 3.5v9" />,
  foldAll: <path d="m5 6.5 3-3 3 3M5 9.5l3 3 3-3" />,
  lock: (
    <>
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.2" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </>
  ),
  contrast: (
    <>
      <circle cx="8" cy="8" r="5.7" />
      <path d="M8 2.3v11.4a5.7 5.7 0 0 0 0-11.4Z" fill="currentColor" stroke="none" />
    </>
  ),
  archive: <path d="M2.5 3h11v3h-11zM3.5 6v7h9V6M6.5 8.7h3" />,
  back: <path d="M13 8H3M7 4 3 8l4 4" />,
  bookmark: <path d="M4.5 2.5h7v11L8 10.8l-3.5 2.7z" />,
  search: (
    <>
      <circle cx="7" cy="7" r="4" />
      <path d="m10 10 3.5 3.5" />
    </>
  ),
  alert: <path d="M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM8 5v3.5M8 11h.01" />,
  warning: <path d="M8 2.8 14 13H2zM8 6.6v3M8 11.4h.01" />,
  failed: <path d="M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM6.2 6.2l3.6 3.6M9.8 6.2 6.2 9.8" />,
  clock: <path d="M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM8 5v3.2l2 1.3" />,
  stop: <rect x="4.5" y="4.5" width="7" height="7" rx="1" fill="currentColor" />,
  pause: <path d="M6 4.5v7M10 4.5v7" strokeWidth="2" />,
  play: <path d="M5 3.2 12.5 8 5 12.8z" />,
  comment: <path d="M2.5 3.5h11v7.5H8L5 13.5V11H2.5z" />,
  clip: <path d="m12.5 7-5 5a2.8 2.8 0 0 1-4-4l5.2-5.2a1.9 1.9 0 0 1 2.7 2.7L6.3 10.6" />,
  auto: <path d="M2.5 4l5 4-5 4zM8.5 4l5 4-5 4z" />,
  brainstorm: <path d="M6 12.5h4M6.5 14h3M8 2a4 4 0 0 0-2.3 7.3c.4.3.6.7.6 1.2h3.4c0-.5.2-.9.6-1.2A4 4 0 0 0 8 2z" />,
  plan: <path d="M6.5 4h7M6.5 8h7M6.5 12h7M2.5 4h1M2.5 8h1M2.5 12h1" />,
  code: <path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5" />,
  terminal: <path d="M2.5 3h11v10h-11zM5 6l2 2-2 2M8.5 10H11" />,
  artifact: <path d="M3 5.5h7.5V13H3zM5.5 5.5V3H13v7.5h-2.5" />,
  picture: <path d="M2.5 3h11v10h-11zM2.5 11l3.2-3.2 2.6 2.6 2-2 3.2 3.2M10.6 5.9h.01" />,
  table: <path d="M2.5 3h11v10h-11zM2.5 6.3h11M2.5 9.7h11M6.5 6.3V13" />,
  column: <path d="M6 3h4v10H6zM2.5 3H6M2.5 13H6M10 3h3.5M10 13h3.5" />,
  key: (
    <>
      <circle cx="5" cy="11" r="2.4" />
      <path d="m6.8 9.2 6-6M10.3 5.7l2 2" />
    </>
  ),
  eye: (
    <>
      <path d="M1.5 8S4 3.8 8 3.8 14.5 8 14.5 8 12 12.2 8 12.2 1.5 8 1.5 8z" />
      <circle cx="8" cy="8" r="1.8" />
    </>
  ),
  stream: <path d="M2 5.5c2-2.4 4 2.4 6 0s4-2.4 6 0M2 10.5c2-2.4 4 2.4 6 0s4-2.4 6 0" />,
  plug: <path d="M5.5 2.5v3M10.5 2.5v3M4 5.5h8V8a4 4 0 0 1-8 0zM8 12v2" />,
  bucket: <path d="M2.8 4.2h10.4L12 13.5H4zM2.8 4.2C2.8 2 13.2 2 13.2 4.2M3.3 7.8h9.4" />,
  board: <path d="M2.5 3h11v10h-11zM6.2 3v10M9.8 3v6.5H6.2" />,
  meeting: <path d="M2.5 4.5H10v7H2.5zM10 7l3.5-2v6L10 9" />,
  slack: <path d="M6.3 2.5 5 13.5M11 2.5 9.7 13.5M2.8 6h10.7M2.5 10h10.7" />,
  context: <path d="M2.5 3.5h11V9M2.5 3.5V11H4v2.5L6.5 11H8M5 6.2h6M5 8.5h3M12 10.5v4M10 12.5h4" />,
  ticket: <path d="M2.5 4.5h11V7a1 1 0 0 0 0 2v2.5h-11V9a1 1 0 0 0 0-2zM9.5 4.5v1M9.5 7.5v1M9.5 10.5v1" />,
  pin: <path d="M6 2.5h4l-.6 4 2.1 2.2h-7l2.1-2.2zM8 8.7v4.8" />,
  full: <path d="M6 3H3v3M10 3h3v3M6 13H3v-3M10 13h3v-3" />,
  unfull: <path d="M3 6h3V3M13 6h-3V3M3 10h3v3M13 10h-3v3" />,
  ui: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
      <path d="M2.5 6h11M6 6v7" />
    </>
  ),
  gauge: <path d="M3.2 12.5a6 6 0 1 1 9.6 0M8 9l2.8-3.2M8 9h.01" />,
  server: (
    <>
      <rect x="2.5" y="2.5" width="11" height="4.75" rx="1" />
      <rect x="2.5" y="8.75" width="11" height="4.75" rx="1" />
      <path d="M5 4.9h.01M5 11.1h.01M8 4.9h3M8 11.1h3" />
    </>
  ),
  database: (
    <>
      <ellipse cx="8" cy="4" rx="5" ry="1.8" />
      <path d="M3 4v8c0 1 2.2 1.8 5 1.8s5-.8 5-1.8V4M3 8c0 1 2.2 1.8 5 1.8S13 9 13 8" />
    </>
  ),
  phone: <path d="M5 2h6v12H5zM7.5 11.8h1" />,
  laptop: <path d="M3.5 3.5h9V10h-9zM1.8 12.5h12.4" />,
  keyboard: (
    <>
      <rect x="1.5" y="4" width="13" height="8.5" rx="1.5" />
      <path d="M4.2 6.8h.01M6.7 6.8h.01M9.3 6.8h.01M11.8 6.8h.01M5 9.8h6" />
    </>
  ),
  sliders: (
    <>
      <path d="M2.5 5h5M11 5h2.5M2.5 11H5M8.5 11h5" />
      <circle cx="9.2" cy="5" r="1.7" />
      <circle cx="6.8" cy="11" r="1.7" />
    </>
  ),
  spark: <path d="M8 2.2 9.5 6.5 13.8 8 9.5 9.5 8 13.8 6.5 9.5 2.2 8l4.3-1.5z" />,
  map: (
    <>
      <circle cx="8" cy="3.8" r="1.6" />
      <circle cx="3.8" cy="12" r="1.6" />
      <circle cx="12.2" cy="12" r="1.6" />
      <path d="M7.3 5.2 4.5 10.5M8.7 5.2l2.8 5.3M5.4 12h5.2" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof SHAPES;

/** Only decoration: what it means must also be in words, or in the button's label. */
export function Icon({ name, size = 16, className = "" }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 ${className}`}>
      {SHAPES[name]}
    </svg>
  );
}
