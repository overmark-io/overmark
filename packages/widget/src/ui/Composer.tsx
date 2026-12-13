import { emptyModel, type MentionModel, toBody } from "@overmark/shared/mention-ranges";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { useStore } from "../core/store";
import * as S from "../core/strings";
import { cleanMultiLine, cleanSingleLine } from "../core/text";
import { pageKey } from "../core/url";
import { ErrorLine } from "./Body";
import { useApp } from "./context";
import { IconClose, Spinner } from "./icons";
import { MentionInput } from "./MentionInput";
import { onEscape, usePart } from "./part";

// The composer (widget design §5.1, §7.3, §10.4): beside the picked point on wide screens, a
// bottom sheet on narrow ones. Cmd/Ctrl+Enter sends. Closing keeps the text as a draft.

const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const COUNTER_FROM = 9000;
const MAX = 10_000;

export function Composer() {
  const app = useApp();
  const part = usePart();
  const { store } = app;
  const status = useStore(store, (s) => s.session.status);
  const can = useStore(store, (s) => s.session.can);
  const composer = useStore(store, (s) => s.composer);
  const shot = composer?.shot;
  const slot = useRef<HTMLDivElement>(null);
  const key = `page:${pageKey(part.win.location.href) ?? ""}`;
  const [model, setModel] = useState<MentionModel>(() => part.draft(key) ?? emptyModel());
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  const publicAnon = status === "publicAnon";
  const ended = status === "ended";
  const page = composer?.target === "page";

  // Keep the draft as it is typed: a page change or Escape keeps it (§2.4, §10.6).
  useEffect(() => {
    part.setDraft(key, model.text ? model : null);
  }, [model]);

  // Beside the draft pin (tracked as "draft"), following it in the tracker's pass. Placed before
  // focus: a layer is hidden until it has its position, and a hidden field cannot take focus.
  useLayoutEffect(() => {
    part.follow("composer", page ? null : ref.current, () => part.tracker.point("draft"));
    return () => part.follow("composer", null, () => null);
  }, []);

  useLayoutEffect(() => {
    if (publicAnon) nameRef.current?.focus({ preventScroll: true });
    else field.current?.focus({ preventScroll: true });
  }, []);

  // The capture chunk draws the screenshot's slot (screenshots design §7.1).
  useEffect(() => {
    if (shot && slot.current) part.drawShot(slot.current, shot);
  }, [shot]);

  const body = cleanMultiLine(toBody(model), MAX);
  const length = model.text.length;
  const tooLong = toBody(model).length > MAX;

  const submit = async () => {
    if (busy || ended) return;
    if (publicAnon) {
      if (!cleanSingleLine(nameRef.current?.value ?? "", 80)) {
        setNameError(S.enterName);
        nameRef.current?.focus();
        return;
      }
    }
    if (!body || tooLong) return;
    setBusy(true);
    setError(null);
    const message = await part.submit(model, nameRef.current?.value ?? null);
    setBusy(false);
    if (message) setError(message);
  };

  const ownOnly = publicAnon || can?.seeAll === false;
  const describedBy = [
    error ? "om-composer-error" : "",
    ownOnly ? "om-composer-own" : "",
    length >= COUNTER_FROM ? "om-composer-count" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <section
      ref={ref}
      class={`composer layer surface${page ? " composer-page" : ""}`}
      role="dialog"
      aria-modal="false"
      aria-labelledby="om-composer-title"
      onKeyDown={onEscape(() => part.closeComposer())}
    >
      <span class="grab" aria-hidden="true" />
      <div class="layer-head">
        <h2 class="layer-title" id="om-composer-title">
          {page ? S.composerTitlePage : S.composerTitle}
        </h2>
        <button
          type="button"
          class="btn icon-only"
          aria-label={S.cancel}
          onClick={() => part.closeComposer()}
        >
          <IconClose />
        </button>
      </div>
      <form
        class="composer-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {publicAnon && (
          <label class="field">
            <span class="field-label">{S.yourName}</span>
            <input
              ref={nameRef}
              class="input"
              name="name"
              autocomplete="name"
              maxLength={80}
              aria-invalid={!!nameError || undefined}
              aria-describedby={nameError ? "om-composer-name-error" : undefined}
              onInput={() => setNameError(null)}
            />
            <ErrorLine text={nameError} id="om-composer-name-error" />
          </label>
        )}
        <MentionInput
          model={model}
          onChange={(m) => {
            setModel(m);
            if (error) setError(null);
          }}
          onSubmit={() => void submit()}
          label={S.composerLabel}
          placeholder={S.composerPlaceholder}
          minRows={3}
          maxRows={8}
          mentions={Boolean(can?.mention) && !publicAnon}
          describedBy={describedBy || undefined}
          invalid={Boolean(error) || tooLong}
          inputRef={(el) => {
            field.current = el;
          }}
        />
        {shot && <div class="shot" ref={slot} />}
        {ownOnly && (
          <p class="note" id="om-composer-own">
            {S.ownOnly}
          </p>
        )}
        <ErrorLine text={ended ? S.keptSignedOut : null} />
        <ErrorLine text={error} id="om-composer-error" />
        <div class="composer-foot">
          {length >= COUNTER_FROM ? (
            <span
              class={`hint count${tooLong ? " over" : ""}`}
              id="om-composer-count"
              aria-live="polite"
            >
              {S.charsLeft(MAX - toBody(model).length)}
            </span>
          ) : (
            <span class="hint send-hint">{isMac() ? S.sendHintMac : S.sendHintOther}</span>
          )}
          <button type="button" class="btn" onClick={() => part.closeComposer()}>
            {S.cancel}
          </button>
          <button
            type="submit"
            class="btn primary"
            aria-disabled={!body || tooLong || ended || undefined}
            aria-busy={busy || undefined}
          >
            {busy && <Spinner />}
            {S.comment}
          </button>
        </div>
      </form>
    </section>
  );
}
