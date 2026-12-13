import { CircleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { FieldError } from "#components/ui/field";

/**
 * The error line under a field (dashboard design §9.10): a 14 px icon beside 12 px text, tied to
 * its control by `id`. Errors are never colour alone: the icon and the words say it.
 */
export function FieldMessage({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <FieldError id={id}>
      <CircleAlert size={14} strokeWidth={1.5} aria-hidden="true" className="mt-px flex-none" />
      <span>{children}</span>
    </FieldError>
  );
}
