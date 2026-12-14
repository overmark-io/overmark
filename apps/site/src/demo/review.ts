import { agentReply, seeds } from "./sample";

function find<T extends HTMLElement = HTMLElement>(
  selector: string,
  parent: ParentNode = document,
) {
  const el = parent.querySelector<T>(selector);
  if (!el) throw new Error(`Missing demo element ${selector}`);
  return el;
}
const start = find("#start");
const toggle = find("#toggle");
const sheet = find("#popover");
const composer = find<HTMLDialogElement>("#composer");
const draft = find<HTMLTextAreaElement>("#draft");
const submit = find<HTMLButtonElement>(".submit");
const here = find("#here");
const hand = find<HTMLImageElement>("#hand");
const stem = find("#stem");
const outline = find(".outline");
const picker = find(".picker");
const marks = find("#marks");
const app = find(".app");
const mobile = matchMedia("(max-width:760px)");
const viewport = () => `${innerWidth} × ${innerHeight}`;
const selector = (el: HTMLElement) => `${el.localName}#${el.id}`;
const bound = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

interface Anchor {
  target: HTMLElement;
  x: number;
  y: number;
  view: string;
}
interface Thread extends Anchor {
  text: string;
  replies: string[];
  resolved: boolean;
  following: boolean;
  pin: HTMLButtonElement;
  row: HTMLButtonElement;
}
const threads: Thread[] = [];
let selected: Thread;
let pending: Anchor | undefined;
let filter = "mine";
const filters = document.querySelectorAll<HTMLButtonElement>("[data-filter]");
function showList() {
  let visible = 0;
  for (const t of threads) {
    t.row.hidden = filter === "mentions" || (filter === "following" && !t.following);
    if (!t.row.hidden) visible++;
  }
  const empty = find(".empty");
  empty.hidden = !!visible;
  empty.textContent = visible
    ? ""
    : filter === "mentions"
      ? "No mentions in this demo."
      : "Follow a thread to see it here.";
  for (const button of filters)
    button.setAttribute("aria-pressed", String(button.dataset.filter === filter));
}
for (const button of filters) {
  button.onclick = () => {
    filter = button.dataset.filter ?? "mine";
    showList();
  };
}
find("#follow").onclick = () => {
  selected.following = !selected.following;
  render();
};
let picking = false;
let open = true;
let show = true;
let focusAfterCancel: HTMLElement = start;

function add<K extends keyof HTMLElementTagNameMap>(
  parent: HTMLElement,
  tag: K,
  cls: string,
  text = "",
) {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  parent.append(el);
  return el;
}
const label = add(marks, "span", "tag");
const dot = add(marks, "span", "pending");

function rect(el: HTMLElement) {
  const { width, height, left, top } = el.getBoundingClientRect();
  return { width, height, left: left + scrollX, top: top + scrollY };
}
function coords(t: Anchor) {
  const r = rect(t.target);
  return { x: r.left + r.width * t.x, y: r.top + r.height * t.y };
}
function move(el: HTMLElement, x: number, y: number) {
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
}
function measure(el: HTMLElement, r: ReturnType<typeof rect>) {
  return `${selector(el)} ${Math.round(r.width)} × ${Math.round(r.height)}`;
}

// The fingertip is 1.7% from the left, 41.2% of the image width down.
function layout() {
  const r = rect(here);
  const { x, y } = coords(threads[0]);
  const width = bound(
    (document.documentElement.clientWidth - x - (mobile.matches ? 49 : 67)) / 0.983,
    0,
    938,
  );
  hand.style.width = `${width}px`;
  hand.style.top = `${y - rect(find("#review")).top - width * 0.412}px`;
  find("#size").textContent = viewport();
  here.classList.toggle("marked", show && !picking);
  marks.hidden = !show || picking;
  stem.hidden = true;
  const copy = find(".hero-copy");
  if (open && selected === threads[0] && show && !picking) {
    const ty = y + Math.max(mobile.matches ? 65 : 92, width * 0.202 + 11, r.height * 0.46 + 42);
    if (mobile.matches)
      copy.style.setProperty("--room", `${ty - r.top - r.height + sheet.offsetHeight + 32}px`);
    else copy.style.removeProperty("--room");
    stem.hidden = false;
    move(stem, x + 0.065 * r.height, r.top + r.height * 0.98);
    stem.style.height = `${ty - r.top - r.height * 0.98 + 1}px`;
    move(
      sheet,
      mobile.matches
        ? (innerWidth - sheet.offsetWidth) / 2
        : Math.min(x - 9, innerWidth - sheet.offsetWidth - 12),
      ty,
    );
  } else copy.style.removeProperty("--room");
  if (marks.hidden) return;
  label.textContent = measure(here, r);
  move(label, r.left - 0.045 * r.height - 1, r.top + r.height * 0.98 + 1);
  threads.forEach((t, index) => {
    const { pin } = t;
    const p = coords(t);
    move(
      pin,
      bound(p.x + (index === 0 ? 6 : -6), 8, innerWidth - pin.offsetWidth - 9),
      p.y - pin.offsetHeight + 3,
    );
  });
  dot.hidden = !pending;
  if (pending) {
    const p = coords(pending);
    move(dot, bound(p.x - 5, 8, innerWidth - 30), p.y - 20);
    move(
      composer,
      bound(p.x - 22, 12, innerWidth - composer.offsetWidth - 12),
      bound(p.y - scrollY + 18, 12, innerHeight - composer.offsetHeight - 12),
    );
  } else if (open && selected !== threads[0]) {
    const p = coords(selected);
    move(
      sheet,
      bound(p.x - 22, 12, innerWidth - sheet.offsetWidth - 12),
      Math.min(p.y + 18, find("footer").offsetTop - sheet.offsetHeight),
    );
  }
}
function message(parent: HTMLElement, text: string, agent = false) {
  const m = add(parent, "div", "message");
  const author = add(m, "div", agent ? "author agent" : "author", agent ? "Agent" : "You");
  if (agent) add(author, "em", "", "API key");
  add(author, "span", "time", "Just now");
  add(m, "div", "", text);
}
function render(compact = false) {
  threads.forEach((t, i) => {
    const status = t.resolved ? "Resolved" : "Open";
    t.pin.setAttribute("aria-label", `Comment ${i + 1}, ${status}: ${t.text}`);
    t.pin.setAttribute("aria-expanded", String(open && t === selected));
    t.row.setAttribute("aria-current", String(t === selected));
    t.row.classList.toggle("active", t === selected);
    t.row.classList.toggle("resolved", t.resolved);
    t.row.setAttribute("aria-description", status);
  });
  for (const status of document.querySelectorAll(".status")) {
    status.classList.toggle("resolved", selected.resolved);
    status.replaceChildren(document.createElement("i"), selected.resolved ? "Resolved" : "Open");
  }
  find("#follow").textContent = selected.following ? "Unfollow" : "Follow";
  showList();
  find("#resolve").textContent = selected.resolved ? "Reopen" : "Resolve";
  for (const pane of [find("#conversation"), find("#widget")]) {
    pane.replaceChildren();
    message(pane, selected.text);
    if (!compact || pane.id === "conversation")
      selected.replies.forEach((text, i) => {
        message(pane, text, selected === threads[0] && i === 0);
      });
    pane.scrollTop = pane.scrollHeight;
  }
  find("#selector").textContent = selector(selected.target);
  find("#viewport").textContent = selected.view;
  sheet.hidden = !open;
  toggle.textContent = `${show ? "Hide" : "Show"} pins (${threads.length})`;
  layout();
}
function activate(thread: Thread, onPage: boolean) {
  if (thread !== selected) {
    for (const form of document.querySelectorAll<HTMLFormElement>(".reply")) {
      form.reset();
      find<HTMLButtonElement>("button", form).disabled = true;
    }
  }
  if (onPage) filter = "mine";
  selected = thread;
  open = onPage;
  show = true;
  app.classList.remove("list");
  render();
  if (open) find("#see").focus();
  else if (mobile.matches) find(".back").focus();
}
function dismiss(restore = false) {
  open = false;
  sheet.hidden = true;
  selected.pin.setAttribute("aria-expanded", "false");
  layout();
  if (restore) selected.pin.focus();
}
function createThread(anchor: Anchor, text: string, replies: string[] = []) {
  const pin = add(marks, "button", "pin", String(threads.length + 1));
  const row = add(find("#threads"), "button", "row");
  const t = { ...anchor, text, replies, pin, row, resolved: false, following: false };
  threads.push(t);
  add(row, "i", "");
  add(row, "span", "", text);
  add(row, "small", "", "You · / · now");
  pin.onclick = () => (open && selected === t ? dismiss() : activate(t, true));
  row.onclick = () => activate(t, false);
  return t;
}
function reset() {
  for (const t of threads) {
    t.pin.remove();
    t.row.remove();
  }
  threads.length = 0;
  for (const seed of seeds) {
    const replies =
      seed.id === "here"
        ? [agentReply]
        : seed.id === "host"
          ? ["Yes. The app serves MCP on /mcp."]
          : [];
    createThread({ ...seed, target: find(`#${seed.id}`), view: viewport() }, seed.text, replies);
  }
  for (const input of document.querySelectorAll<HTMLInputElement>(".reply input")) {
    input.value = "";
    input.dispatchEvent(new Event("input"));
  }
  draft.value = "";
  submit.disabled = true;
  filter = "mine";
  selected = threads[0];
  selected.following = true;
  open = true;
  show = true;
  app.classList.remove("list");
  render(true);
}
function inspect(el: HTMLElement | null, e?: PointerEvent) {
  outline.hidden = !el;
  if (!el) return;
  const r = rect(el);
  move(outline, r.left, r.top);
  outline.style.width = `${r.width}px`;
  outline.style.height = `${r.height}px`;
  find(".outline span").textContent = measure(el, r);
  outline.classList.toggle("scan", e?.pointerType === "mouse");
  if (e) outline.style.setProperty("--pointer", `${e.pageX - r.left}px ${e.pageY - r.top}px`);
}
function pickMode(active: boolean) {
  picking = active;
  document.body.classList.toggle("armed", active);
  picker.hidden = !active;
  for (const control of document.querySelectorAll<HTMLElement>(
    ".app, .actions, .measure, #reset, main a, .snippet",
  ))
    control.inert = active;
  outline.hidden = true;
  for (const target of document.querySelectorAll<HTMLElement>("[data-pick]")) {
    if (active) target.tabIndex = 0;
    else target.removeAttribute("tabindex");
  }
  here.tabIndex = 0;
  if (active) {
    dismiss();
    find("#title").focus({ preventScroll: true });
    find("#title").scrollIntoView({ block: "nearest" });
    find("#notice").textContent = "Choose an element with Tab and Enter. Escape cancels.";
  } else layout();
}
function choose(target: HTMLElement, event?: MouseEvent) {
  focusAfterCancel = picking ? start : here;
  const r = target.getBoundingClientRect();
  pending = {
    target,
    x: event ? (event.clientX - r.x) / r.width : 0.5,
    y: event ? (event.clientY - r.y) / r.height : 0.5,
    view: viewport(),
  };
  show = true;
  dismiss();
  pickMode(false);
  find("#chosen").textContent = selector(target);
  composer.showModal();
  layout();
  draft.focus();
}
function cancel() {
  pending = undefined;
  composer.close();
  layout();
  focusAfterCancel.focus();
}
composer.oncancel = (e) => {
  e.preventDefault();
  cancel();
};
find("#composer button").onclick = cancel;
draft.oninput = () => {
  submit.disabled = !draft.value.trim();
};
draft.onkeydown = (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    submit.click();
  }
};
find<HTMLFormElement>("#composer form").onsubmit = (e) => {
  e.preventDefault();
  if (!pending || !draft.value.trim()) return;
  const t = createThread(pending, draft.value.trim());
  draft.value = "";
  submit.disabled = true;
  pending = undefined;
  composer.close();
  activate(t, true);
  find("#notice").textContent = "Comment added to Inbox.";
};
start.onclick = () => pickMode(true);
find(".picker button").onclick = () => {
  pickMode(false);
  start.focus();
};
find("#close").onclick = () => dismiss(true);
find("#reset").onclick = () => {
  reset();
  find("#notice").textContent = "Demo reset.";
};
toggle.onclick = () => {
  show = !show;
  dismiss();
  render();
};
find("#resolve").onclick = () => {
  selected.resolved = !selected.resolved;
  render();
};
find("#see").onclick = (e) => {
  e.preventDefault();
  dismiss();
  app.classList.remove("list");
  filter = "mine";
  showList();
  find("#inbox").scrollIntoView();
  (mobile.matches ? find(".back") : selected.row).focus({ preventScroll: true });
};
find("#onpage").onclick = (e) => {
  e.preventDefault();
  selected.target.scrollIntoView({ block: "center" });
  activate(selected, true);
  sheet.scrollIntoView({ block: "nearest" });
};
find(".back").onclick = () => {
  app.classList.add("list");
  if (selected.row.hidden) find('.tabs [aria-pressed="true"]').focus();
  else selected.row.focus();
};
for (const form of document.querySelectorAll<HTMLFormElement>(".reply")) {
  const input = find<HTMLInputElement>("input", form);
  const button = find<HTMLButtonElement>("button", form);
  input.oninput = () => {
    button.disabled = !input.value.trim();
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!input.value.trim()) return;
    selected.replies.push(input.value.trim());
    input.value = "";
    button.disabled = true;
    render();
    input.focus();
    find("#notice").textContent = "Reply added.";
  };
}
document.addEventListener("keydown", (e) => {
  if (composer.open) return;
  if (e.key === "Escape") {
    if (picking) {
      pickMode(false);
      start.focus();
    } else if (open) dismiss(sheet.contains(document.activeElement));
  }
  if (
    e.target instanceof HTMLElement &&
    (e.target === here || (picking && e.target.matches("[data-pick]"))) &&
    [" ", "Enter"].includes(e.key)
  ) {
    e.preventDefault();
    choose(e.target);
  }
});
document.addEventListener("pointermove", (e) => {
  if (picking && e.target instanceof Element) inspect(e.target.closest("[data-pick]"), e);
});
document.addEventListener("focusin", (e) => {
  if (picking && e.target instanceof HTMLElement)
    inspect(e.target.matches("[data-pick]") ? e.target : null);
});
document.addEventListener(
  "click",
  (e) => {
    if (!(e.target instanceof Element) || picker.contains(e.target)) return;
    if (picking) {
      if (!e.target.closest("main")) {
        pickMode(false);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const el = e.target.closest<HTMLElement>("[data-pick]");
      if (el) choose(el, e.detail ? e : undefined);
    } else if (e.target === here) choose(here, e);
  },
  true,
);
here.tabIndex = 0;
here.setAttribute("role", "button");
here.setAttribute("aria-description", "Leave a demo comment");
for (const control of document.querySelectorAll("[data-waiting]"))
  control.removeAttribute("data-waiting");
for (const control of document.querySelectorAll<HTMLElement>(
  ".reply,.back,#dimensions,#resolve,#reset,#follow,.tabs",
))
  control.hidden = false;
reset();
window.addEventListener("resize", layout);
document.fonts.ready.then(layout);
const observer = new ResizeObserver(layout);
for (const el of [here, sheet, app, find("main")]) observer.observe(el);
