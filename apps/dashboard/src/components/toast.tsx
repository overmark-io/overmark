import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { Toast, ToastAction, ToastProvider, ToastViewport } from "#components/ui/toast";

// `useToast()(text, action?)` (restyle design §6.3; dashboard design §9.8): at most three, each
// for clamp(2.5 s, 60 ms × characters, 8 s). Radix pauses them while hovered, focused or the
// window is in the background. The list is one polite live region holding the only copy of the
// text: Radix's own announcer copy is switched off, so there is one text node per toast.

interface ToastItem {
  id: number;
  text: string;
  action?: { label: string; onClick: () => void };
  open: boolean;
}

type Show = (text: string, action?: ToastItem["action"]) => void;

const ToastContext = createContext<Show>(() => {});

export const useToast = () => useContext(ToastContext);

const duration = (text: string) => Math.min(Math.max(2500, text.length * 60), 8000);

export function Toaster({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const show = useCallback<Show>((text, action) => {
    setItems((prev) => {
      const open = prev.filter((i) => i.open);
      const next = [...open, { id: nextId.current++, text, action, open: true }];
      return next.slice(-3);
    });
  }, []);

  const value = useMemo(() => show, [show]);
  return (
    <ToastContext.Provider value={value}>
      <ToastProvider swipeDirection="right" label="Notifications">
        {children}
        {items.map((item) => (
          <Toast
            key={item.id}
            open={item.open}
            duration={duration(item.text)}
            onOpenChange={(open) => {
              if (open) return;
              setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, open: false } : i)));
              // Gone after the exit animation.
              setTimeout(() => setItems((prev) => prev.filter((i) => i.id !== item.id)), 200);
            }}
          >
            <span data-radix-toast-announce-exclude="" className="min-w-0">
              {item.text}
            </span>
            {item.action ? (
              <ToastAction
                altText={item.action.label}
                data-radix-toast-announce-exclude=""
                onClick={() => item.action?.onClick()}
              >
                {item.action.label}
              </ToastAction>
            ) : null}
          </Toast>
        ))}
        <ToastViewport aria-live="polite" aria-relevant="additions text" />
      </ToastProvider>
    </ToastContext.Provider>
  );
}
