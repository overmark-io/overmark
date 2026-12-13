import type { ReactNode } from "react";
import { Mark } from "#components/mark";
import { cn } from "#lib/utils";

// Every signed-out screen: no card. The form sits straight on the canvas in a centred 400 px
// column, under the 28 px mark and the wordmark; the title at display size (26/32) with one muted
// line. `titleHidden` keeps the h1 for screen readers and the announcer when the button already
// says it (sign-in).

const HEX = /^#[0-9a-f]{6}$/i;

export function AccountLayout({
  title,
  children,
  footer,
  eyebrow,
  brandColor,
  titleHidden,
}: {
  title: ReactNode;
  children: ReactNode;
  /** Under the form ("No account? Create one"). */
  footer?: ReactNode;
  /** Small text above the title (the invite's brand name). */
  eyebrow?: ReactNode;
  /** The inviting organization's brand colour, shown next to the eyebrow when it is `#rrggbb`. */
  brandColor?: string | null;
  titleHidden?: boolean;
}) {
  const swatch = brandColor && HEX.test(brandColor) ? brandColor : null;
  return (
    <div className="flex min-h-dvh flex-col items-center bg-canvas px-6 pt-[min(14vh,120px)] pb-12">
      <main id="content" tabIndex={-1} className="flex w-full max-w-[400px] flex-col gap-8">
        <p className="flex items-center gap-2.5 text-foreground">
          <Mark size={28} />
          <span className="wordmark">Overmark</span>
        </p>
        <div className="flex flex-col">
          {eyebrow ? (
            <p className="mb-1 flex min-w-0 items-center gap-2 text-meta text-muted-foreground">
              {swatch ? (
                <span
                  aria-hidden="true"
                  className="size-2.5 flex-none rounded-sm"
                  // CSSOM through React, allowed by SA8's style-src (dashboard design §8).
                  style={{ backgroundColor: swatch }}
                />
              ) : null}
              <span className="name">{eyebrow}</span>
            </p>
          ) : null}
          <h1 tabIndex={-1} className={cn(titleHidden ? "sr-only" : "mb-6 text-display")}>
            {title}
          </h1>
          {children}
        </div>
        {footer ? <div className="text-body text-muted-foreground">{footer}</div> : null}
      </main>
    </div>
  );
}
