import { wordmark } from "@overmark/shared/brand";
import { type CSSProperties, createContext, type ReactNode, useContext } from "react";
import type { Branding } from "../../services/branding";
import { buttonTextColor, linkColor, needsOutline } from "../contrast";

// The one layout every email uses, so branding, the button and the footer exist once.
// Table markup and inline styles because that is what email clients render reliably.

export const OVERMARK_URL = "https://overmark.io";

/** A self-hosted PNG for clients without SVG support. Text remains if images are blocked. */
export const MailOrigin = createContext("");

function EmailMark({ size }: { size: number }) {
  const origin = useContext(MailOrigin);
  return (
    <img
      data-skip-in-text="true"
      src={`${origin}/overmark.png`}
      alt=""
      width={size}
      height={size}
      style={{ verticalAlign: "middle" }}
    />
  );
}

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const TEXT = "#111827";
const MUTED = "#6b7280";
const PAGE = "#f4f4f5";
const CARD_BORDER = "#e4e4e7";
const LOGO_MAX_HEIGHT = 40;
const LOGO_MAX_WIDTH = 200;

const table = { role: "presentation", cellPadding: 0, cellSpacing: 0, border: 0 } as const;

/** Why a notification arrived and how to stop it (notifications design §5.1). */
export interface EmailFooter {
  /** "you follow this thread"; the sentence is "You get this because <reason>." */
  reason: string;
  unsubscribeUrl: string;
  /** `/account/notifications` for users; null for guests. */
  manageUrl: string | null;
}

export function EmailLayout({
  branding,
  preview,
  footer,
  children,
}: {
  branding: Branding;
  /** Inbox preview line; hidden in the body and left out of the text version. */
  preview: string;
  /** Notification emails only; transactional emails carry none. */
  footer?: EmailFooter;
  children: ReactNode;
}) {
  return (
    <html lang="en" dir="ltr">
      <head>
        <meta httpEquiv="Content-Type" content="text/html; charset=UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light" />
        <meta name="supported-color-schemes" content="light" />
        <title>{preview}</title>
      </head>
      <body style={{ margin: 0, padding: 0, backgroundColor: PAGE, fontFamily: FONT }}>
        <div
          data-skip-in-text="true"
          style={{ display: "none", overflow: "hidden", maxHeight: 0, opacity: 0, fontSize: 1 }}
        >
          {preview}
        </div>
        <table {...table} width="100%" style={{ backgroundColor: PAGE }}>
          <tbody>
            <tr>
              <td align="center" style={{ padding: "32px 12px" }}>
                <table {...table} width="100%" style={{ maxWidth: 560 }}>
                  <tbody>
                    <tr>
                      <td style={{ padding: "0 8px 20px" }}>
                        <Brand branding={branding} showMark={!footer} />
                      </td>
                    </tr>
                    <tr>
                      <td
                        style={{
                          backgroundColor: "#ffffff",
                          border: `1px solid ${CARD_BORDER}`,
                          borderRadius: 8,
                          padding: "32px 28px",
                          color: TEXT,
                          fontSize: 16,
                          lineHeight: "24px",
                        }}
                      >
                        {children}
                      </td>
                    </tr>
                    {footer ? <FooterRow footer={footer} /> : null}
                    <tr>
                      <td
                        align="center"
                        style={{ padding: "20px 8px 0", fontSize: 12, lineHeight: "18px" }}
                      >
                        <a href={OVERMARK_URL} style={{ color: MUTED, textDecoration: "none" }}>
                          Powered by Overmark
                        </a>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </td>
            </tr>
          </tbody>
        </table>
      </body>
    </html>
  );
}

function FooterRow({ footer }: { footer: EmailFooter }) {
  const link = { color: MUTED, textDecoration: "underline" } as const;
  return (
    <tr>
      <td
        align="center"
        style={{ padding: "20px 8px 0", color: MUTED, fontSize: 12, lineHeight: "18px" }}
      >
        You get this because {footer.reason}.{" "}
        <a href={footer.unsubscribeUrl} style={{ ...link, fontWeight: 600 }}>
          Unsubscribe
        </a>
        {footer.manageUrl ? (
          <>
            {" · "}
            <a href={footer.manageUrl} style={link}>
              Manage notifications
            </a>
          </>
        ) : null}
      </td>
    </tr>
  );
}

function Brand({ branding, showMark }: { branding: Branding; showMark: boolean }) {
  if (branding.logoUrl) {
    // Fits inside 200×40 keeping its aspect ratio: a square mark is 40 tall, a wide wordmark
    // 200 wide. Both dimensions auto with max limits, because a fixed height plus a max width
    // squashes logos wider than 5:1. The height attribute is for Outlook, which ignores CSS
    // max sizes and would otherwise show the file at full size.
    return (
      <img
        src={branding.logoUrl}
        alt={branding.brandName}
        height={LOGO_MAX_HEIGHT}
        style={{
          display: "block",
          height: "auto",
          width: "auto",
          maxHeight: LOGO_MAX_HEIGHT,
          maxWidth: LOGO_MAX_WIDTH,
          border: 0,
          outline: "none",
          textDecoration: "none",
        }}
      />
    );
  }
  return (
    <span style={{ fontSize: 20, lineHeight: "28px", fontWeight: 700, color: TEXT }}>
      {showMark && branding.brandName === wordmark.name ? (
        <>
          <EmailMark size={22} />{" "}
        </>
      ) : null}
      {branding.brandName}
    </span>
  );
}

export function EmailHeading({ children }: { children: ReactNode }) {
  return (
    <h1 style={{ margin: "0 0 16px", fontSize: 22, lineHeight: "30px", fontWeight: 700 }}>
      {children}
    </h1>
  );
}

export function EmailText({ children, muted }: { children: ReactNode; muted?: boolean }) {
  const style: CSSProperties = { margin: "0 0 16px" };
  if (muted) Object.assign(style, { color: MUTED, fontSize: 14, lineHeight: "20px" });
  return <p style={style}>{children}</p>;
}

/**
 * The call to action, filled with the brand color, label in whichever of white or near-black
 * reads better on it. Followed by the same link as text for clients that block the button.
 * In the text version the button becomes "Label https://…" and the fallback is left out.
 */
export function EmailButton({
  href,
  color,
  children,
}: {
  href: string;
  color: string;
  children: ReactNode;
}) {
  const text = buttonTextColor(color);
  // A pale brand color (mint, white) would melt into the white card without an edge.
  const outline = needsOutline(color) ? { border: "1px solid #d4d4d8" } : {};
  return (
    <>
      <table {...table} style={{ margin: "8px 0 24px" }}>
        <tbody>
          <tr>
            <td style={{ backgroundColor: color, borderRadius: 6, ...outline }}>
              <a
                href={href}
                target="_blank"
                rel="noopener"
                style={{
                  display: "inline-block",
                  padding: "12px 24px",
                  color: text,
                  fontSize: 16,
                  lineHeight: "20px",
                  fontWeight: 600,
                  textDecoration: "none",
                  borderRadius: 6,
                }}
              >
                {children}
              </a>
            </td>
          </tr>
        </tbody>
      </table>
      <p
        data-skip-in-text="true"
        style={{ margin: "0 0 16px", color: MUTED, fontSize: 14, lineHeight: "20px" }}
      >
        If the button does not work, open this link:
        <br />
        <a
          href={href}
          style={{ color: linkColor(color), wordBreak: "break-all", textDecoration: "underline" }}
        >
          {href}
        </a>
      </p>
    </>
  );
}
