import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";
import type { ComponentProps } from "react";
import { Alert, AlertDescription } from "#components/ui/alert";

// Info, warning, error and success notes on shadcn's Alert (restyle design §6.3). Rest props are
// spread (code S9); `role` is the caller's: "alert" for errors that just appeared, "status" for
// notices, none for standing text.

const TONES = {
  info: { icon: Info, variant: "info" },
  warn: { icon: TriangleAlert, variant: "warning" },
  error: { icon: CircleAlert, variant: "destructive" },
  ok: { icon: CircleCheck, variant: "success" },
} as const;

export function Note({
  tone = "info",
  children,
  ...props
}: Omit<ComponentProps<typeof Alert>, "variant"> & { tone?: keyof typeof TONES }) {
  const { icon: Icon, variant } = TONES[tone];
  return (
    <Alert variant={variant} {...props}>
      <Icon strokeWidth={1.5} aria-hidden="true" />
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}
