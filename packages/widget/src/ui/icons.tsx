import { mark } from "@overmark/shared/brand";
import type { JSX } from "preact";

// One icon set drawn for the widget (widget design §10.2): 16 px, 1.5 px stroke, currentColor,
// hidden from assistive technology. SVG elements from JSX, never strings (§9).

function Icon({ children }: { children: JSX.Element | JSX.Element[] }) {
  return (
    <svg
      class="icon"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

/** Speech bubble with a plus: start a comment. */
export const IconComment = () => (
  <Icon>
    <path d="M3.5 2.75h9a1.75 1.75 0 0 1 1.75 1.75v5.5a1.75 1.75 0 0 1-1.75 1.75H8l-3.25 2.5v-2.5H3.5A1.75 1.75 0 0 1 1.75 10V4.5A1.75 1.75 0 0 1 3.5 2.75Z" />
    <path d="M8 5v4M6 7h4" />
  </Icon>
);

/** Page with lines: comments on this page. */
export const IconPage = () => (
  <Icon>
    <path d="M4.25 1.75h5l3 3v8.5a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-10.5a1 1 0 0 1 1-1Z" />
    <path d="M9.25 1.75v3h3M5.75 8.25h4.5M5.75 11h3" />
  </Icon>
);

/** Tray: inbox. */
export const IconInbox = () => (
  <Icon>
    <path d="M1.75 9.25 3.6 3.4a1 1 0 0 1 .95-.65h6.9a1 1 0 0 1 .95.65l1.85 5.85v3a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1v-3Z" />
    <path d="M1.75 9.25h3.5l1 1.5h3.5l1-1.5h3.5" />
  </Icon>
);

export const IconEye = () => (
  <Icon>
    <path d="M1.5 8s2.4-4.75 6.5-4.75S14.5 8 14.5 8 12.1 12.75 8 12.75 1.5 8 1.5 8Z" />
    <circle cx="8" cy="8" r="2" />
  </Icon>
);

export const IconEyeOff = () => (
  <Icon>
    <path d="M6.2 3.5A6.3 6.3 0 0 1 8 3.25c4.1 0 6.5 4.75 6.5 4.75a11.6 11.6 0 0 1-1.9 2.55M4.1 4.6C2.4 5.8 1.5 8 1.5 8s2.4 4.75 6.5 4.75a6.4 6.4 0 0 0 3.3-.9" />
    <path d="M6.6 6.6a2 2 0 0 0 2.8 2.8M2 2l12 12" />
  </Icon>
);

export const IconClose = () => (
  <Icon>
    <path d="m4 4 8 8M12 4l-8 8" />
  </Icon>
);

export const IconMore = () => (
  <Icon>
    <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" stroke-width="2.25" />
  </Icon>
);

export const IconSignOut = () => (
  <Icon>
    <path d="M6.25 2.75h-2.5a1 1 0 0 0-1 1v8.5a1 1 0 0 0 1 1h2.5M10.5 11l3-3-3-3M13.25 8H6.5" />
  </Icon>
);

export const BrandMark = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox={mark.viewBox} aria-hidden="true">
    <path d={mark.ring} fill="currentColor" />
    <path d={mark.pin} fill="var(--om-signal)" />
  </svg>
);

/** Four arrows: move the toolbar. */
export const IconMove = () => (
  <Icon>
    <path d="M8 1.75v12.5M1.75 8h12.5M6 3.75l2-2 2 2M6 12.25l2 2 2-2M3.75 6l-2 2 2 2M12.25 6l2 2-2 2" />
  </Icon>
);

export const IconHide = () => (
  <Icon>
    <path d="M2.75 8h10.5" />
  </Icon>
);

export const IconExternal = () => (
  <Icon>
    <path d="M9.5 2.75h3.75V6.5M13 3 7.5 8.5M11.25 9.5v2.75a1 1 0 0 1-1 1h-6.5a1 1 0 0 1-1-1v-6.5a1 1 0 0 1 1-1H6.5" />
  </Icon>
);

export const IconAlert = () => (
  <Icon>
    <circle cx="8" cy="8" r="6.25" />
    <path d="M8 4.75v3.75M8 11h.01" />
  </Icon>
);

export const IconCheck = () => (
  <Icon>
    <path d="m3.25 8.5 3 3 6.5-7" />
  </Icon>
);

export const IconBell = () => (
  <Icon>
    <path d="M4 6.5a4 4 0 0 1 8 0c0 3.25 1.25 4.5 1.25 4.5H2.75S4 9.75 4 6.5ZM6.5 13.25a1.6 1.6 0 0 0 3 0" />
  </Icon>
);

export const IconUser = () => (
  <Icon>
    <circle cx="8" cy="5.5" r="2.75" />
    <path d="M2.75 13.5c.6-2.4 2.7-3.75 5.25-3.75s4.65 1.35 5.25 3.75" />
  </Icon>
);

export const IconChevronDown = () => (
  <Icon>
    <path d="m4.5 6.5 3.5 3.5 3.5-3.5" />
  </Icon>
);

export const IconSend = () => (
  <Icon>
    <path d="M8 13V3.5M4 7.25 8 3.25l4 4" />
  </Icon>
);

/** 14 px busy indicator (a static "…" under reduced motion, via CSS). */
export const Spinner = () => (
  <span class="spinner" aria-hidden="true">
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <circle
        cx="7"
        cy="7"
        r="5.5"
        stroke="currentColor"
        stroke-opacity=".25"
        stroke-width="1.75"
      />
      <path
        d="M12.5 7A5.5 5.5 0 0 0 7 1.5"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
      />
    </svg>
  </span>
);
