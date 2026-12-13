import { MessageSquare } from "lucide-react";
import { Kbd } from "#components/ui/kbd";
import { FINE_POINTER, useMedia } from "#lib/media";

// The thread pane with nothing selected: a soft icon tile, one centred line, and on fine pointers
// the j / k hint. The first row is not opened for the person: opening marks a thread read.

export function EmptyPane({ text }: { text: string }) {
  const fine = useMedia(FINE_POINTER);
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-body text-muted-foreground">
      <span
        aria-hidden="true"
        className="flex size-9 items-center justify-center rounded-md bg-muted text-faint"
      >
        <MessageSquare size={18} strokeWidth={1.5} />
      </span>
      <p>{text}</p>
      {fine ? (
        <p className="flex items-center gap-1.5 text-meta">
          <Kbd>j</Kbd>
          <Kbd>k</Kbd>
          <span>move through the list</span>
        </p>
      ) : null}
    </div>
  );
}
