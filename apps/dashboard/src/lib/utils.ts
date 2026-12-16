import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Overmark's type scale and colour names (restyle design §3, §4.3), so `cn("text-control
// text-faint")` keeps both classes: tailwind-merge would otherwise read both as colours.
const merge = extendTailwindMerge({
  extend: {
    theme: {
      text: [
        "meta",
        "control",
        "body",
        "read",
        "title",
        "display",
        "code",
        "code-lg",
        "entry",
        "small",
        "label",
        "heading",
        "dialog",
        "mono",
      ],
      color: [
        "canvas",
        "faint",
        "unread",
        "mention",
        "mention-bg",
        "status-open",
        "status-progress",
        "status-resolved",
        "on-status",
        "ok",
        "ok-soft",
        "resolve",
        "resolve-foreground",
        "warn",
        "warn-strong",
        "warn-soft",
        "danger-soft",
        "brand-soft",
        "destructive-foreground",
        "primary-hover",
      ],
      radius: ["sm", "md", "lg", "xl"],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return merge(clsx(inputs));
}
