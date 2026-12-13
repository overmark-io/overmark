import { FormDialog } from "#components/form-dialog";
import { Kbd, KbdGroup } from "#components/ui/kbd";

// The `?` dialog (dashboard design §6.1, §9.12; restyle design §7.1 adds ⌘B).

const ROWS: [string[], string][] = [
  [["j", "↓"], "Next comment"],
  [["k", "↑"], "Previous comment"],
  [["Enter"], "Open the comment"],
  [["/"], "Search comments"],
  [["Esc"], "Close the thread"],
  [["g", "i"], "Go to Inbox"],
  [["g", "p"], "Go to the organization’s projects"],
  [["⌘ or Ctrl", "B"], "Show or hide the sidebar"],
  [["?"], "Show these shortcuts"],
];

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <FormDialog open={open} onClose={onClose} title="Keyboard shortcuts" size="confirm">
      <dl className="m-0 grid grid-cols-[max-content_1fr] items-center gap-x-4 gap-y-2.5">
        {ROWS.map(([keysOf, what]) => (
          <div key={what} className="contents">
            <dt>
              <KbdGroup>
                {keysOf.map((k) => (
                  <Kbd key={k}>{k}</Kbd>
                ))}
              </KbdGroup>
            </dt>
            <dd className="m-0">{what}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-meta text-muted-foreground">
        Shortcuts work when the focus isn’t in a text field.
      </p>
    </FormDialog>
  );
}
