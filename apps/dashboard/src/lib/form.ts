import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { isFailure } from "../api/client";
import { messageFor } from "../api/messages";

// One small form hook (dashboard design §2.5). Validates with a zod schema on submit, then on
// blur and change of a field that has shown an error ("reward early, punish late"). A server
// `validation` failure with issues lands on its fields; anything else is the form's error.
// The schema is passed in, so this module never imports zod itself.

export interface Issue {
  path: PropertyKey[];
  message: string;
}

export interface SchemaLike<T> {
  safeParse(
    value: unknown,
  ): { success: true; data: T } | { success: false; error: { issues: Issue[] } };
}

export type FieldErrors<V> = { [K in keyof V & string]?: string };

export interface UseForm<V extends Record<string, unknown>> {
  values: V;
  set: <K extends keyof V>(key: K, value: V[K]) => void;
  /** Validates one field after the first submit (on blur). */
  touch: (key: keyof V & string) => void;
  errors: FieldErrors<V>;
  /** Shown above the button. */
  formError: string | null;
  setFormError: (message: string | null) => void;
  setFieldError: (key: keyof V & string, message: string | null) => void;
  submitting: boolean;
  onSubmit: (event?: FormEvent) => Promise<void>;
  reset: (values?: V) => void;
}

/** Field messages: the schema's own, which the account schemas word per §9.10. */
function issuesToErrors<V>(issues: Issue[]): FieldErrors<V> {
  const out: Record<string, string> = {};
  for (const issue of issues) {
    const key = issue.path[0];
    if (typeof key === "string" && !(key in out)) out[key] = issue.message;
  }
  return out as FieldErrors<V>;
}

/** A field the server refused for a reason the SPA's own schema did not catch (§4.2). */
export const SERVER_FIELD_TEXT = "This wasn’t accepted. Check it and try again.";

export function useForm<V extends Record<string, unknown>, T>(options: {
  schema: SchemaLike<T>;
  initial: V;
  submit: (data: T) => Promise<unknown>;
  /** Maps a failure to field errors before the generic text (e.g. INVALID_PASSWORD). */
  mapError?: (error: unknown) => { field?: keyof V & string; message: string } | null;
}): UseForm<V> {
  const [values, setValues] = useState<V>(options.initial);
  const [errors, setErrors] = useState<FieldErrors<V>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submitted = useRef(false);
  const busy = useRef(false);
  const latest = useRef(values);
  latest.current = values;
  const opts = useRef(options);
  opts.current = options;

  const validateField = useCallback((key: keyof V & string, next: V) => {
    const result = opts.current.schema.safeParse(next);
    const all: FieldErrors<V> = result.success ? {} : issuesToErrors<V>(result.error.issues);
    setErrors((prev) => {
      const copy = { ...prev };
      if (all[key]) copy[key] = all[key];
      else delete copy[key];
      return copy;
    });
  }, []);

  const errorsRef = useRef(errors);
  errorsRef.current = errors;

  const set = useCallback(
    <K extends keyof V>(key: K, value: V[K]) => {
      const next = { ...latest.current, [key]: value };
      latest.current = next;
      setValues(next);
      // A field that shows an error re-checks as the person fixes it.
      if (errorsRef.current[key as keyof V & string]) validateField(key as keyof V & string, next);
    },
    [validateField],
  );

  const touch = useCallback(
    (key: keyof V & string) => {
      if (submitted.current) validateField(key, latest.current);
    },
    [validateField],
  );

  // After a submit that ends with field errors, focus moves to the first invalid field of the
  // form (review L11), once the errors have rendered and set `aria-invalid`.
  const formEl = useRef<HTMLFormElement | null>(null);
  const focusInvalid = useRef(false);
  useEffect(() => {
    if (!focusInvalid.current) return;
    focusInvalid.current = false;
    formEl.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus();
  });

  const onSubmit = useCallback(async (event?: FormEvent) => {
    event?.preventDefault();
    if (event?.currentTarget instanceof HTMLFormElement) formEl.current = event.currentTarget;
    // A second submit while one is pending is ignored, not queued.
    if (busy.current) return;
    submitted.current = true;
    setFormError(null);
    const result = opts.current.schema.safeParse(latest.current);
    if (!result.success) {
      setErrors(issuesToErrors<V>(result.error.issues));
      focusInvalid.current = true;
      return;
    }
    setErrors({});
    busy.current = true;
    setSubmitting(true);
    try {
      await opts.current.submit(result.data);
    } catch (error) {
      const mapped = opts.current.mapError?.(error);
      if (mapped?.field) {
        setErrors({ [mapped.field]: mapped.message } as FieldErrors<V>);
        focusInvalid.current = true;
      } else if (mapped) {
        setFormError(mapped.message);
      } else if (isFailure(error) && error.code === "validation") {
        // The server's issue says which field, never what to show (§4.2, review L2): the field
        // gets the SPA's own wording for it, or a generic line.
        const issues = (error.details.issues as Issue[] | undefined) ?? [];
        const field = error.details.field;
        const fields = new Set<string>();
        for (const issue of issues) {
          const key = issue.path[0];
          if (typeof key === "string" && key in latest.current) fields.add(key);
        }
        if (typeof field === "string" && field in latest.current) fields.add(field);
        if (fields.size > 0) {
          const out: Record<string, string> = {};
          for (const key of fields) out[key] = SERVER_FIELD_TEXT;
          setErrors(out as FieldErrors<V>);
          focusInvalid.current = true;
        } else {
          setFormError(messageFor(error));
        }
      } else {
        setFormError(messageFor(error));
      }
    } finally {
      busy.current = false;
      setSubmitting(false);
    }
  }, []);

  const reset = useCallback((next?: V) => {
    submitted.current = false;
    setValues(next ?? opts.current.initial);
    setErrors({});
    setFormError(null);
  }, []);

  const setFieldError = useCallback((key: keyof V & string, message: string | null) => {
    setErrors((prev) => {
      const copy = { ...prev };
      if (message) copy[key] = message;
      else delete copy[key];
      return copy;
    });
  }, []);

  return {
    values,
    set,
    touch,
    errors,
    formError,
    setFormError,
    setFieldError,
    submitting,
    onSubmit,
    reset,
  };
}
