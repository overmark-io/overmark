import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { CountLine } from "#lib/counts";
import { Button } from "./button";
import { FormDialog } from "./form-dialog";

// The result of a removal or a transfer (dashboard design §5.3, §5.5): one line per non-zero
// count, with a link where the reader may follow up (`links`, code review: no object of
// booleans).

export function CountsDialog({
  open,
  onClose,
  title,
  lead,
  lines,
  links,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  lead: ReactNode;
  lines: CountLine[];
  /** Organization ids for the Members and API keys links; omitted where the reader has none. */
  links?: { members?: string; apiKeys?: string };
}) {
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={title}
      size="confirm"
      actions={
        <Button data-autofocus onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <p>{lead}</p>
        <ul className="flex list-disc flex-col gap-1.5 pl-5">
          {lines.map((line) => {
            const org =
              line.link === "members"
                ? links?.members
                : line.link === "api-keys"
                  ? links?.apiKeys
                  : undefined;
            return (
              <li key={line.text}>
                <span>{line.text}</span>
                {org && line.link ? (
                  <>
                    {" · "}
                    <Button variant="link" asChild>
                      <Link
                        to="/o/$orgId/settings/$section"
                        params={{ orgId: org, section: line.link }}
                        onClick={onClose}
                      >
                        {line.link === "members" ? "Members" : "API keys"}
                      </Link>
                    </Button>
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
    </FormDialog>
  );
}
