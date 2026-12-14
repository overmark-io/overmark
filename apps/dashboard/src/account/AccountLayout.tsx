import type { ReactNode } from "react";
import { preload } from "react-dom";
import { Wordmark } from "#components/mark";

const HEX = /^#[0-9a-f]{6}$/i;

export function AccountLayout({
  title,
  children,
  footer,
  eyebrow,
  brandColor,
}: {
  title: ReactNode;
  children: ReactNode;
  /** Under the form ("No account? Create one"). */
  footer?: ReactNode;
  /** Small text above the title (the invite's brand name). */
  eyebrow?: ReactNode;
  /** The inviting organization's brand colour, shown next to the eyebrow when it is `#rrggbb`. */
  brandColor?: string | null;
}) {
  const swatch = brandColor && HEX.test(brandColor) ? brandColor : null;
  preload("/fonts/archivo.woff2", { as: "font", type: "font/woff2", crossOrigin: "anonymous" });
  return (
    <div className={eyebrow ? "auth custom-brand" : "auth"}>
      <link rel="stylesheet" href="/auth.css" precedence="auth" />
      <main id="content" tabIndex={-1}>
        <div className="auth-bar">
          <Wordmark />
        </div>
        <div className="auth-sheet flex flex-col">
          {eyebrow ? (
            <p className="mb-1 flex min-w-0 items-center gap-2 text-meta text-muted-foreground">
              {swatch ? (
                <svg aria-hidden="true" className="size-2.5 flex-none" viewBox="0 0 10 10">
                  <rect width="10" height="10" rx="2" fill={swatch} />
                </svg>
              ) : null}
              <span className="name">{eyebrow}</span>
            </p>
          ) : null}
          <h1 tabIndex={-1}>{title}</h1>
          {children}
          {footer ? (
            <div className="auth-footer text-body text-muted-foreground">{footer}</div>
          ) : null}
        </div>
      </main>
    </div>
  );
}
