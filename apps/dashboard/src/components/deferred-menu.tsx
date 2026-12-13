import { Slot } from "radix-ui";
import {
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useTransition,
} from "react";

// The shell and inbox need buttons on first paint but not Radix Menu, Popper or scroll lock.
// Warm the chunk on intent. Keep the actual button in place (including focus) until activation,
// then mount Radix open and leave it mounted for dismissal, focus return and subsequent opens.
const load = () => import("./ui/dropdown-menu");
// A failed prefetch surfaces through the route boundary only if the menu is requested.
const warm = () => load().catch(() => {});
type Menu = Awaited<ReturnType<typeof load>>;
type Content = ComponentProps<Menu["DropdownMenuContent"]>;

export type MenuItems = (menu: Menu) => ReactNode;

export function DeferredMenu({
  trigger,
  label,
  children,
  ...content
}: Pick<Content, "align" | "side" | "className"> & {
  trigger: ReactElement;
  label: string;
  children: MenuItems;
}) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [pending, startTransition] = useTransition();
  const keyboard = useRef(false);
  const activation = useRef<AbortController | null>(null);
  useEffect(() => () => activation.current?.abort(), []);

  function activate(fromKeyboard: boolean) {
    keyboard.current = fromKeyboard;
    // Don't steal focus back if the user has moved on during a slow download.
    const controller = new AbortController();
    activation.current = controller;
    const { signal } = controller;
    const cancel = () => controller.abort();
    window.addEventListener("blur", cancel, { signal });
    document.addEventListener("pointerdown", cancel, { capture: true, signal });
    document.addEventListener("keydown", cancel, { capture: true, signal });
    startTransition(async () => {
      try {
        const loaded = await load();
        if (!signal.aborted) setMenu(loaded);
      } finally {
        cancel();
      }
    });
  }

  if (!menu) {
    return (
      <Slot.Root
        data-slot="dropdown-menu-trigger"
        data-state="closed"
        aria-haspopup="menu"
        aria-expanded={false}
        aria-busy={pending || undefined}
        onPointerEnter={warm}
        onFocus={warm}
        onPointerDown={(e) => {
          if (e.button !== 0 || e.ctrlKey) return;
          e.preventDefault();
          activate(false);
        }}
        onKeyDown={(e) => {
          if (!["Enter", " ", "ArrowDown"].includes(e.key)) return;
          e.preventDefault();
          activate(true);
        }}
      >
        {trigger}
      </Slot.Root>
    );
  }

  const { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent } = menu;
  return (
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label={label}
        aria-labelledby={undefined}
        {...content}
        onFocus={(event) => {
          // Radix wasn't mounted to observe the opening keypress on the first open.
          if (!keyboard.current || event.target !== event.currentTarget) return;
          keyboard.current = false;
          event.currentTarget
            .querySelector<HTMLElement>('[role^="menuitem"]:not([data-disabled])')
            ?.focus({ preventScroll: true });
        }}
      >
        {children(menu)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
