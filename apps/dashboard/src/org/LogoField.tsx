import { LOGO_LIMITS } from "@overmark/shared/limits";
import type { BrandingResponse } from "@overmark/shared/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Button } from "#components/button";
import { ConfirmDialog } from "#components/confirm-dialog";
import { FieldMessage } from "#components/field-message";
import { Note } from "#components/note";
import { useToast } from "#components/toast";
import { SettingsRow } from "#components/ui/settings-row";
import { api, requestBytes } from "../api/client";
import { keys } from "../api/keys";
import { messageFor } from "../api/messages";
import { useSignedInMe } from "../api/queries/me";
import { storageStateQuery } from "../api/queries/settings";
import { refreshAccessOn } from "../lib/access";
import { fileSize } from "../lib/bytes";
import { useWriteProps } from "../shell/billing-access";

// The logo of an organization's emails or a project's override (notifications design §6.3), as a
// settings row: the hint and the current logo's facts on the left, the logo on a white tile,
// Upload or Replace and Remove on the right. The type and size are checked here before sending; the server checks
// everything again. Uploads save at once, apart from the brand name and colour form.

/** The logo row's description: what may be uploaded and how it is shown. */
export const LOGO_HINT =
  "PNG, JPEG or WebP, up to 256 KB. Shown at most 200 × 40 in emails; upload twice that for sharp screens. SVG isn’t supported.";

const TYPES: Record<string, string> = {
  "image/png": "PNG",
  "image/jpeg": "JPEG",
  "image/webp": "WebP",
};

/**
 * The logo's address as a path on this origin. The API answers `${PUBLIC_URL}/api/v1/logos/<id>`,
 * which is this origin behind a correct setup; the path keeps the image under `img-src 'self'`
 * whatever the configured URL says.
 */
export function logoSrc(url: string | null): string | null {
  if (!url) return null;
  try {
    const { pathname } = new URL(url, location.origin);
    return /^\/api\/v1\/logos\/[A-Za-z0-9_-]{1,64}$/.test(pathname) ? pathname : null;
  } catch {
    return null;
  }
}

/** A client-side refusal for `file`, or null when it may be sent. */
export function logoFileProblem(file: { type: string; size: number }): string | null {
  if (!(LOGO_LIMITS.types as readonly string[]).includes(file.type)) {
    return "Use a PNG, JPEG or WebP image. SVG isn’t supported.";
  }
  if (file.size > LOGO_LIMITS.maxBytes) {
    return `This file is ${fileSize(file.size)}. Use an image of at most 256 KB.`;
  }
  if (file.size === 0) return "This file is empty.";
  return null;
}

/** The server's refusal of an upload, in the field's words. */
function uploadError(e: unknown): string {
  const code = (e as { code?: string }).code;
  if (code === "validation") {
    return "Use a PNG, JPEG or WebP image of at most 256 KB and 2048 × 2048 pixels.";
  }
  if (code === "payload_too_large") return "Use an image of at most 256 KB.";
  if (code === "unsupported_media_type") return "Use a PNG, JPEG or WebP image.";
  if (code === "storage_off")
    return "File storage is off on this instance, so logos can’t be uploaded.";
  if (code === "storage_unavailable")
    return "File storage isn’t working right now. Try again later.";
  return messageFor(e);
}

export function LogoField({
  scope,
  data,
}: {
  scope: { kind: "org" | "project"; id: string };
  data: BrandingResponse;
}) {
  const writeProps = useWriteProps();
  const me = useSignedInMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const storage = useQuery(storageStateQuery);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<"upload" | "remove" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const own = data.branding.logo;
  const ownSrc = own ? logoSrc(data.branding.logoUrl) : null;
  const inheritedSrc = !own && scope.kind === "project" ? logoSrc(data.resolved.logoUrl) : null;
  const shown = ownSrc ?? inheritedSrc;
  const storageDown = storage.data !== undefined && storage.data !== "ok";
  const path = `${scope.kind === "org" ? "/organizations" : "/projects"}/${scope.id}/branding/logo`;

  const saved = (res: BrandingResponse) => {
    queryClient.setQueryData(keys.branding(me.user.id, scope.kind, scope.id), res);
    if (scope.kind === "org") {
      void queryClient.invalidateQueries({
        predicate: (q) => q.queryKey[1] === "branding" && q.queryKey[2] === "project",
      });
    }
    void queryClient.invalidateQueries({
      predicate: (q) => q.queryKey[1] === "emailPreviews",
    });
  };

  const upload = async (file: File) => {
    const problem = logoFileProblem(file);
    setError(problem);
    if (problem) return;
    setPending("upload");
    try {
      saved(await requestBytes<BrandingResponse>("PUT", path, file, file.type));
      toast(own ? "Logo replaced" : "Logo uploaded");
    } catch (e) {
      refreshAccessOn(queryClient, e);
      setError(uploadError(e));
    } finally {
      setPending(null);
    }
  };

  const remove = async () => {
    setPending("remove");
    setRemoveError(null);
    try {
      saved(await api<BrandingResponse>("DELETE", path));
      setConfirming(false);
      toast("Logo removed");
    } catch (e) {
      refreshAccessOn(queryClient, e);
      setRemoveError(messageFor(e));
    } finally {
      setPending(null);
    }
  };

  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const facts = own
    ? `${TYPES[own.contentType] ?? own.contentType} · ${own.width} × ${own.height} · ${fileSize(own.size)}`
    : shown
      ? "The organization’s logo"
      : null;
  return (
    <div className="flex flex-col">
      <SettingsRow
        control="auto"
        label="Logo"
        description={
          <span className="flex flex-col gap-0.5">
            <span id={hintId}>{LOGO_HINT}</span>
            {facts ? <span className="tabular-nums text-foreground">{facts}</span> : null}
          </span>
        }
      >
        <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
          {shown ? (
            // White in both themes: emails are light. Fixed box, so nothing moves as it loads.
            <div className="flex h-12 w-[136px] flex-none items-center justify-center rounded-md bg-white px-2.5 shadow-1">
              <img
                src={shown}
                alt={own ? "Current logo" : "Organization’s logo"}
                className="block h-auto max-h-8 w-auto max-w-full"
              />
            </div>
          ) : null}
          {storageDown ? null : (
            <>
              <input
                ref={input}
                type="file"
                {...writeProps}
                accept={LOGO_LIMITS.types.join(",")}
                hidden
                data-testid="logo-file"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void upload(file);
                }}
              />
              <Button
                variant="secondary"
                pending={pending === "upload"}
                pendingLabel="Uploading…"
                disabled={pending === "remove"}
                {...writeProps}
                aria-describedby={[error ? errorId : null, hintId].filter(Boolean).join(" ")}
                onClick={() => input.current?.click()}
              >
                <Upload strokeWidth={1.5} aria-hidden="true" />
                {own ? "Replace" : "Upload logo"}
              </Button>
              {own ? (
                <Button
                  variant="ghost"
                  disabled={pending !== null}
                  onClick={() => {
                    setRemoveError(null);
                    setConfirming(true);
                  }}
                >
                  {scope.kind === "project" ? "Use organization’s" : "Remove"}
                </Button>
              ) : null}
            </>
          )}
        </div>
      </SettingsRow>
      {storageDown || error ? (
        <div className="flex flex-col gap-2 px-4 pb-3">
          {storageDown ? (
            <Note tone="warn">
              {storage.data === "off"
                ? "Storage is off on this instance, so logos can’t be uploaded."
                : "Storage isn’t working on this instance, so logos can’t be uploaded until it is."}
            </Note>
          ) : null}
          {error ? <FieldMessage id={errorId}>{error}</FieldMessage> : null}
        </div>
      ) : null}
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Remove logo?"
        confirmLabel="Remove logo"
        onConfirm={() => void remove()}
        pending={pending === "remove"}
        error={removeError}
      >
        {scope.kind === "project"
          ? "This project’s emails show the organization’s logo again, or its brand name if it has none."
          : "Emails show the brand name instead, unless a project has its own logo."}
      </ConfirmDialog>
    </div>
  );
}
