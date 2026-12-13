// Every text the widget shows. Named exports, used as `import * as S`, so the minifier can
// shorten the names (widget design §13: English only, one file). Sentence case,
// no "please". Functions take values that are rendered as text nodes, never as HTML.
export const region = "Overmark comments";
export const launcher = (unread: number) =>
  `Open Overmark comments${unread > 0 ? `, ${unread} unread` : ""}`;

// Toolbar (§10.4, §10.7)
export const toolbar = "Overmark";
export const comment = "Comment";
export const commentLabel = "Comment on this page";
export const thisPage = "This page";
export const thisPageLabel = (open: number) => `Comments on this page, ${open} open`;
export const inbox = "Inbox";
export const inboxLabel = (unread: number) => `Inbox, ${unread} unread`;
export const hidePins = "Hide pins";
export const showPins = "Show pins";
export const more = "Account and more";
export const hide = "Hide Overmark";
export const close = "Close";
export const paused = "Public comments are paused on this site.";
export const loading = "Loading Overmark";

// Account menu
export const signOut = "Sign out";
export const forgetMe = "Forget me on this browser";
export const forgetConfirm =
  "You won’t be able to edit your comments or see your inbox here again.";
export const forgetAction = "Forget me";
/** Guests only: opens the server page `/guest/email` (notifications design §4.3). */
export const emailMe = "Email me about replies";
export const cancel = "Cancel";
export const signIn = "Sign in with Overmark";
/** The effective roles `POST /session` answers with, in the dashboard's words (`lib/roles.ts`). */
export const roleNames = {
  instance_admin: "Instance admin",
  org_owner: "Owner",
  org_admin: "Admin",
  project_admin: "Project admin",
  moderator: "Moderator",
  reporter: "Reporter",
  none: "No role",
} as Record<string, string>;
export const guestRole = "Guest";
export const memoryOnly = "You’ll be signed out when this page reloads.";

// Moving the toolbar (§14)
export const moveToolbar = "Move toolbar";
export const sides = ["Top", "Right", "Bottom", "Left"];
export const along = [
  ["left", "centre", "right"],
  ["top", "middle", "bottom"],
];
export const grip = (where: string) => `Move toolbar, now ${where}. Arrow keys move it`;
export const movedTo = (where: string) => `Toolbar moved: ${where}`;

// Session cards (§4.1)
export const unavailableTitle = "Overmark isn’t available here";
export const originNotAllowed = (origin: string) =>
  [
    "Overmark isn’t switched on for this address. If this is your site, add ",
    origin,
    " to the project’s allowed domains.",
  ] as const;
export const cantReach = "Can’t reach Overmark";
export const cantReachBody = "Check your connection and try again.";
export const embeddedFrame = "Overmark can’t run in this embedded frame.";
export const retry = "Retry";
export const invitedTitle = "You’re invited";
export const invitedBy = (inviter: string | null, project: string) =>
  inviter
    ? ([inviter, " invited you to comment on ", project] as const)
    : (["", "You’re invited to comment on ", project] as const);
export const yourName = "Your name";
export const enterName = "Enter your name";
export const start = "Start commenting";
export const accountInviteTitle = "This invitation is for an account";
export const accountInvite =
  "This invitation is for an Overmark account. Open it on Overmark to accept it, then sign in here.";
export const openInvite = "Open the invitation";
export const askInviteTitle = "Comments by invitation";
/** The title says it is by invitation; the body only says what to do (subtraction list). */
export const askInvite = "Ask the site’s team for an invite link.";
export const endedTitle = "Signed out";
export const ended = "Your access to this site’s comments has ended.";
export const deadInviteTitle = "Invite link not working";
export const deadInvite =
  "This invite link doesn’t work any more. Ask the site’s team for a new one.";
export const alreadySignedIn = (name: string) => `You’re already signed in as ${name}`;
export const signedInAs = (name: string) => `Signed in as ${name}`;
export const signedOut = "Signed out";
export const tooManyAttempts = (minutes: number) =>
  `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;

// Account sign-in (§4.6)
export const popupBlocked =
  "Your browser blocked the sign-in window. Allow pop-ups for this site and try again.";
export const popupWaiting = "Finish signing in in the Overmark window.";
export const signInFailed = "Signing in didn’t work. Try again.";
export const popupClosed =
  "The sign-in window closed before you were signed in. If it said it can’t reach the site, this site’s Cross-Origin-Opener-Policy blocks signing in here; ask its team for an invite link.";

// API errors (§4.8)
export const errors = {
  mentions: "Someone you mentioned can’t be mentioned here.",
  validation: "That couldn’t be saved. Check the text and try again.",
  conflict: "This thread is full (200 replies).",
  plan: "This project has reached its comment limit.",
  tooLarge: "That’s too long to send.",
  rateLimited: (seconds: number) => `Too many requests. Try again in ${seconds} s.`,
  unreachable: "Couldn’t reach Overmark. Try again.",
  forbidden: "You can’t do that any more.",
};

// Pick mode (§5.1)
export const pickHint = "Click anything to comment";
export const pickHintTouch = "Tap anything to comment";
export const wholePage = "Whole page";
export const pickAnnounce =
  "Pick mode. Tab to an element and press Enter, or press Enter now to comment on the whole page. Escape cancels.";
export const pickCancelled = "Pick mode cancelled";

// Composer (§7.3, §10.4)
export const composerPlaceholder = "What should change here?";
export const composerLabel = "Comment";
export const composerTitle = "New comment";
export const composerTitlePage = "Comment on the whole page";
export const sendHintMac = "⌘↵ to send";
export const sendHintOther = "Ctrl↵ to send";
export const ownOnly = "Only you and this site’s team see your comments.";
export const keptSignedOut = "You’re signed out. Your text is kept.";
export const charsLeft = (n: number) => `${n} characters left`;
export const commentAdded = "Comment added";
export const sentWithoutShot = "Sent without the screenshot.";
export const notSent = "Not sent";
export const notSentAnnounce = (message: string) => `Comment not sent. ${message}`;
export const yourComment = "Your comment";
export const discard = "Discard";
export const sending = "Sending…";

// Pins (§6.4)
export const pinsGroup = "Comments on this page";
export const pinLabel = (
  n: number,
  name: string,
  guest: string | null,
  status: string,
  replies: number,
  unread: boolean,
) =>
  `Comment ${n} by ${name}${guest ? `, ${guest}` : ""}, ${status}, ${replies} ${replies === 1 ? "reply" : "replies"}${unread ? ", unread" : ""}`;
export const pendingPin = "New comment, being written";
export const sendingPin = "Comment being sent";
export const failedPin = "Comment not sent";
export const clusterLabel = (n: number) => `${n} comments here`;

// Statuses
export const status = { open: "Open", in_progress: "In progress", resolved: "Resolved" } as Record<
  string,
  string
>;
/** "open", "in progress", "resolved": for labels. */
export const statusWord = (s: string) => (status[s] ?? s).toLowerCase();
/** The status button’s label, and the announcement after a change. */
export const statusLabel = (s: string) => `Status: ${statusWord(s)}`;

// Panel (§8, §10.4)
export const panelLabel = "Comments";
export const tabPage = "This page";
export const tabInbox = "Inbox";
export const showResolved = "Show resolved";
export const closePanel = "Close panel";
export const groupOnPage = "On this page";
export const groupHidden = "Not visible right now";
export const groupDetached = "Not found on the page";
export const groupDetachedNote = "The element these were left on has changed or is gone.";
export const groupPage = "Page comments";
export const groupOther = "Other versions of this page";
export const truncated = "Showing the newest 300";
export const emptyPage = "No comments on this page yet.";
export const emptyMine = "Comments you write or are assigned will be here.";
export const emptyFollowing = "Threads you follow will be here.";
export const emptyMentions = "When someone mentions you, it shows up here.";
export const emptyUnread = "Nothing unread here.";
export const tryAgain = "Try again";
export const loadMore = "Load more";
export const listMine = "Mine";
export const listFollowing = "Following";
export const listMentions = "Mentions";
export const unreadOnly = "Unread only";
export const unread = "Unread";
export const otherPage = "On another page";
export const replies = (n: number) => `${n} ${n === 1 ? "reply" : "replies"}`;
export const inboxLists = "Inbox lists";

// Thread (§7, §10.4)
export const threadLabel = (n: number | null, name: string) =>
  n ? `Comment ${n} by ${name}` : `Comment by ${name}`;
export const resolve = "Resolve";
export const reopen = "Reopen";
export const assign = "Assign";
export const assignedTo = (name: string) => `Assigned to ${name}`;
export const unassign = "Unassign";
export const noAssignees = "No one can be assigned here";
export const follow = "Follow thread";
export const unfollow = "Unfollow thread";
export const moreActions = "More actions";
export const edit = "Edit";
export const deleteLabel = "Delete";
export const save = "Save";
export const edited = "(edited)";
export const editedBy = (name: string) => `Edited by ${name}`;
export const confirmDeleteThread = "Delete this comment and its replies?";
export const confirmDeleteReply = "Delete this reply?";
export const replyPlaceholder = "Reply";
export const replyLabel = "Reply";
export const send = "Send";
export const writtenOn = (host: string) => `Written on ${host}`;
export const openVersion = (query: string) => `Open the version ${query}`;
export const replySent = "Reply sent";
export const markedResolved = "Marked as resolved";
export const reopened = "Reopened";
export const deleted = "Comment deleted";
export const replyDeleted = "Reply deleted";
export const gone = "That comment no longer exists";
export const notHere = "That comment isn’t available here.";
export const team = "Team";
export const api = "API";
export const assigneeLoading = "Loading people…";

// Mentions (§7.4)
export const mentionNone = "No one by that name can be mentioned here";
export const mentionList = "People";

// Console (developers)
export const warnBuiltIns =
  "Overmark: this page changes JavaScript built-ins the widget relies on, so it doesn’t start.";
export const warnBrowser =
  "Overmark: this browser is too old for the widget (needs the Popover API).";
export const infoTriggerOff = (what: string) =>
  `Overmark: ${what} is switched off for this project.`;
