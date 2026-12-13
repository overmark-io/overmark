import type {
  Comment,
  CommentDetail,
  CreateCommentBody,
  InboxCounts,
  InboxList,
  Person,
  Reply,
  WidgetConfig,
  WidgetSession,
} from "@overmark/shared";
import type { Shot, ShotState } from "../capture/types";
import type { Store } from "../core/store";
import type { Pos } from "../ui/position";

// The store's state (widget design §3.1). Part A owns `ui` and `session`; part B owns `page`,
// `anchors`, `thread`, `inbox`, `clusters` and `composer`. The people cache and drafts live in
// their controllers (`mentions/people.ts`, `app/part.tsx`): nothing renders from them.

/** §4.1. */
export type SessionStatus =
  | "loading"
  | "unavailable"
  | "signedIn"
  | "needName"
  | "inviteNeedsAccount"
  | "askInvite"
  | "publicAnon"
  | "ended";

export type Unavailable =
  /** The browser refused the answer: this origin is not allowed (or the key is wrong). */
  | { reason: "origin"; origin: string }
  /** `Origin: null`: a sandboxed frame without `allow-same-origin`. */
  | { reason: "frame" }
  | { reason: "network" };

export interface PendingInvite {
  token: string;
  inviter: string | null;
  project: string;
  guestAllowed: boolean;
}

export interface TriggerSettings {
  hotkey: { enabled: boolean; combo: string };
  inviteLink: boolean;
  storedSession: boolean;
  element: boolean;
  floatingButton: boolean;
  jsApi: boolean;
}

export interface SessionSlice {
  status: SessionStatus;
  actor: WidgetSession["actor"] | null;
  can: WidgetSession["can"] | null;
  project: WidgetSession["project"] | null;
  config: WidgetConfig | null;
  triggers: TriggerSettings | null;
  expiresAt: string | null;
  /** What kind of session is stored: decides "Sign out" or "Forget me". */
  kind: "guest" | "user" | null;
  unavailable: Unavailable | null;
  invite: PendingInvite | null;
  /** The invite link in the URL could not be used. */
  deadInvite: boolean;
  /** Storage is blocked: the session lasts until this page reloads. */
  memoryOnly: boolean;
  /** Account sign-in in progress or failed (§4.6). */
  connect: { state: "idle" | "waiting" | "redeeming"; error: string | null };
}

export interface Toast {
  id: number;
  text: string;
}

export interface UiSlice {
  /** The toolbar (or the session card) is on screen. */
  shown: boolean;
  /** Pick mode is on; the panel, thread and composer have their own flags. */
  layer: "none" | "pick";
  /** The panel is open (it stays open under a thread popover on wide screens). */
  panelOpen: boolean;
  panelTab: "page" | "inbox";
  inboxList: "mine" | "following" | "mentions";
  pinsVisible: boolean;
  showResolved: boolean;
  toast: Toast | null;
  /** The chosen toolbar position (§14): the person's, else the site's `data-position`; null: none. */
  place: Pos | null;
  /** Where the toolbar is drawn: `place` after the narrow and right-to-left rules. */
  pos: Pos;
  /** The page is right-to-left: the default position is bottom left. */
  rtl: boolean;
  theme: "auto" | "light" | "dark";
  /** `data-overmark-mode` of the current opening; stored as `metadata.mode` on comments. */
  mode: string | null;
  /** The launcher is drawn (floating button setting on, widget hidden). */
  launcher: boolean;
  /** The narrow layout (sheets, centred toolbar), from the visual viewport's width (§10.3). */
  narrow: boolean;
  /** Polite announcement for screen readers. */
  announce: string;
}

/** A comment being sent or that failed (§7.3): shown as a pending or "Not sent" pin and row. */
export interface LocalComment {
  id: string;
  body: string;
  /** The request body without its text. */
  context: Omit<CreateCommentBody, "body">;
  state: "sending" | "failed";
  error: string | null;
  /** The picked element and offsets, so the pending pin follows it. */
  el: Element | null;
  /** The screenshot to send, and its upload once the server has it (Retry reuses it, §7.1). */
  shot?: Shot;
  upload?: string;
  /** The screenshot could not be uploaded: the comment went without it. */
  lost?: boolean;
}

export interface PageSlice {
  /** `pageKey(location.href)`: path and query. */
  key: string | null;
  threads: Map<string, Comment>;
  /** Thread ids by `createdAt` ascending: the pin numbers (index + 1). */
  order: string[];
  loaded: boolean;
  loading: boolean;
  truncated: boolean;
  error: string | null;
  local: LocalComment[];
}

export type AnchorState = "attached" | "hidden" | "detached" | "none";

export interface PendingReply {
  id: string;
  body: string;
  state: "sending" | "failed";
  error: string | null;
}

export interface ThreadSlice {
  id: string | null;
  /** The list's copy until the detail arrives. */
  comment: Comment | CommentDetail | null;
  replies: Reply[] | null;
  pending: PendingReply[];
  error: string | null;
  /** Docked to the panel (no pin) or beside its pin. */
  docked: boolean;
  /** Controls with a request in flight (`status`, `assign`, `follow`, `comment`, `reply:<id>`). */
  busy: Record<string, true>;
  /** Inline messages next to the control that failed, by the same keys. */
  errors: Record<string, string>;
}

export interface InboxListState {
  items: Comment[];
  nextCursor: string | null;
  loaded: boolean;
  loading: boolean;
  error: string | null;
}

export interface InboxSlice {
  counts: InboxCounts | null;
  countsAt: number;
  unreadOnly: boolean;
  lists: Record<InboxList, InboxListState>;
}

export interface Draft {
  text: string;
  mentions: { start: number; end: number; person: Person }[];
}

export interface Cluster {
  first: string;
  members: string[];
}

export interface AppState {
  ui: UiSlice;
  session: SessionSlice;
  page: PageSlice;
  anchors: Map<string, AnchorState>;
  thread: ThreadSlice;
  inbox: InboxSlice;
  /** Clusters of nearby pins, computed at settle (§6.5). */
  clusters: Cluster[];
  /** Composer: where it points and its screenshot (null when closed). */
  composer: { target: "pick" | "page"; shot?: ShotState | null } | null;
}

const emptyList = (): InboxListState => ({
  items: [],
  nextCursor: null,
  loaded: false,
  loading: false,
  error: null,
});

export const emptyPage = (key: string | null): PageSlice => ({
  key,
  threads: new Map(),
  order: [],
  loaded: false,
  loading: false,
  truncated: false,
  error: null,
  local: [],
});

export const emptyThread = (): ThreadSlice => ({
  id: null,
  comment: null,
  replies: null,
  pending: [],
  error: null,
  docked: false,
  busy: {},
  errors: {},
});

export const emptyInbox = (): InboxSlice => ({
  counts: null,
  countsAt: 0,
  unreadOnly: false,
  lists: { mine: emptyList(), following: emptyList(), mentions: emptyList() },
});

export type AppStore = Store<AppState>;

export function initialState(theme: UiSlice["theme"] = "auto"): AppState {
  return {
    ui: {
      shown: false,
      layer: "none",
      panelOpen: false,
      panelTab: "page",
      inboxList: "mine",
      pinsVisible: true,
      showResolved: false,
      toast: null,
      place: null,
      pos: { side: "bottom", at: 2 },
      rtl: false,
      theme,
      mode: null,
      launcher: false,
      narrow: false,
      announce: "",
    },
    session: {
      status: "loading",
      actor: null,
      can: null,
      project: null,
      config: null,
      triggers: null,
      expiresAt: null,
      kind: null,
      unavailable: null,
      invite: null,
      deadInvite: false,
      memoryOnly: false,
      connect: { state: "idle", error: null },
    },
    page: emptyPage(null),
    anchors: new Map(),
    thread: emptyThread(),
    inbox: emptyInbox(),
    clusters: [],
    composer: null,
  };
}

/** Patch one slice. */
export function setUi(store: AppStore, patch: Partial<UiSlice>): void {
  store.set((s) => ({ ui: { ...s.ui, ...patch } }));
}

export function setPage(store: AppStore, patch: Partial<PageSlice>): void {
  store.set((s) => ({ page: { ...s.page, ...patch } }));
}

export function setThread(store: AppStore, patch: Partial<ThreadSlice>): void {
  store.set((s) => ({ thread: { ...s.thread, ...patch } }));
}

export function setInbox(store: AppStore, patch: Partial<InboxSlice>): void {
  store.set((s) => ({ inbox: { ...s.inbox, ...patch } }));
}

export function setSession(store: AppStore, patch: Partial<SessionSlice>): void {
  store.set((s) => ({ session: { ...s.session, ...patch } }));
}
