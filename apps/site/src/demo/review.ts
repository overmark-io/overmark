import { dash, marker, widget } from "./icons";
import { agentReply, seeds } from "./sample";
import { compactTime, fullDate, relativeTime, widgetTime } from "./time";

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
const picker = find(".hintbar");
const marks = find("#marks");
const app = find(".app");
const mobile = matchMedia("(max-width:760px)");
const viewport = () => `${innerWidth} × ${innerHeight}`;
const selector = (el: HTMLElement) => `${el.localName}#${el.id}`;
// What the widget records as the anchor's selector and quote (anchor/selector.ts, snippet.ts).
const anchorSelector = (el: HTMLElement) => `#${el.id}`;
const snippet = (el: HTMLElement) => {
  const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, 200) : el.getAttribute("alt") || `<${el.localName}>`;
};
const bound = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

interface Anchor {
  target: HTMLElement;
  x: number;
  y: number;
  view: string;
}
interface Entry {
  text: string;
  agent?: boolean;
  at: number;
}
interface Thread extends Anchor {
  text: string;
  at: number;
  replies: Entry[];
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
  showMenu(false, true);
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
add(dot, "span", "pin-face");
dot.setAttribute("role", "img");
dot.setAttribute("aria-label", "New comment, being written");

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
// The widget's placeBeside (packages/widget/src/ui/place.ts): right of the pin with an 8 px
// gap, flipped left when it doesn't fit, top aligned with the pin, 12 px inside the view.
function beside(x: number, y: number, el: HTMLElement, page: number) {
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  let left = x + 26 + 8;
  if (left + w > page - 12) left = x - 8 - w >= 12 ? x - 8 - w : Math.max(12, page - 12 - w);
  return {
    x: Math.round(left),
    y: Math.round(bound(y - 26, 12, Math.max(12, innerHeight - 12 - h))),
  };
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
        : Math.min(x - 9, document.documentElement.clientWidth - sheet.offsetWidth - 12),
      ty,
    );
  } else copy.style.removeProperty("--room");
  if (marks.hidden) return;
  label.textContent = measure(here, r);
  move(label, r.left - 0.045 * r.height - 1, r.top + r.height * 0.98 + 1);
  // A pin's sharp bottom-left corner sits on its point, as in the widget; kept 8 px inside the
  // page on both sides (clientWidth leaves out a classic scrollbar).
  const page = document.documentElement.clientWidth;
  // 30 px: a selected pin is scaled 1.15 from its bottom-left corner.
  const inside = (x: number, w: number) => bound(x, 8, page - Math.ceil(w * 1.15) - 8);
  threads.forEach((t, index) => {
    const { pin } = t;
    const p = coords(t);
    move(pin, inside(p.x + (index === 0 ? 6 : -6), pin.offsetWidth), p.y - pin.offsetHeight + 3);
  });
  dot.hidden = !pending;
  if (pending) {
    const p = coords(pending);
    const dx = inside(p.x, 26);
    move(dot, dx, p.y - 26);
    // Under 600 px the widget's composer is a bottom sheet (CSS places it).
    const at = beside(dx - scrollX, p.y - scrollY, composer, page);
    if (page < 600) composer.removeAttribute("style");
    else move(composer, at.x, at.y);
  } else if (open && selected !== threads[0]) {
    const { pin } = selected;
    const at = beside(pin.offsetLeft - scrollX, pin.offsetTop + 26 - scrollY, sheet, page);
    move(
      sheet,
      at.x + scrollX,
      Math.min(at.y + scrollY, find("footer").offsetTop - sheet.offsetHeight),
    );
  }
}
function time(parent: HTMLElement, cls: string, at: number, text: string) {
  const el = add(parent, "time", cls, text);
  el.dateTime = new Date(at).toISOString();
  el.title = fullDate(at);
  return el;
}
// The widget's entry (ui/Thread.tsx Entry): avatar with initials, name, chip, time, body.
function widgetEntry(parent: HTMLElement, e: Entry) {
  const m = add(parent, "article", "entry");
  const head = add(m, "div", "entry-head");
  add(head, "span", "avatar", e.agent ? "A" : "Y").setAttribute("aria-hidden", "true");
  const author = add(head, "span", "author");
  add(author, "span", "name", e.agent ? "Agent" : "You");
  if (e.agent) add(author, "span", "chip", "API");
  time(head, "time", e.at, widgetTime(e.at));
  add(m, "p", "body", e.text);
}
// The dashboard's entry (comments/Thread.tsx Entry): tinted avatar or a key, name, badge, time.
function dashEntry(parent: HTMLElement, e: Entry) {
  const m = add(parent, parent.localName === "ol" ? "li" : "div", "entry");
  const head = add(m, "div", "entry-head");
  const avatar = add(head, "span", e.agent ? "avatar key" : "avatar t1", e.agent ? "" : "Y");
  avatar.setAttribute("aria-hidden", "true");
  if (e.agent) avatar.innerHTML = dash.key;
  add(head, "span", "name", e.agent ? "Agent" : "You");
  if (e.agent) add(head, "span", "badge", "API key");
  time(head, "time", e.at, relativeTime(e.at));
  add(m, "p", "body", e.text);
}
function render(compact = false) {
  threads.forEach((t, i) => {
    const status = t.resolved ? "Resolved" : "Open";
    t.pin.setAttribute("aria-label", `Comment ${i + 1}, ${status}: ${t.text}`);
    t.pin.setAttribute("aria-expanded", String(open && t === selected));
    t.pin.classList.toggle("s-resolved", t.resolved);
    t.pin.classList.toggle("selected", open && t === selected);
    const face = find(".pin-face", t.pin);
    if (t.resolved) face.innerHTML = widget.check;
    else face.textContent = String(i + 1);
    if (t === selected) t.row.setAttribute("aria-current", "true");
    else t.row.removeAttribute("aria-current");
    t.row.classList.toggle("active", t === selected);
    t.row.replaceChildren();
    const meta = document.createElement("span");
    add(
      t.row,
      "span",
      "sr",
      `${status} comment by You, ${relativeTime(t.at)}, ${t.replies.length === 1 ? "1 reply" : `${t.replies.length} replies`}: ${t.text}`,
    );
    const glyph = add(t.row, "span", "glyph");
    glyph.innerHTML = marker(t.resolved);
    glyph.setAttribute("aria-hidden", "true");
    add(t.row, "span", "preview", t.text).setAttribute("aria-hidden", "true");
    meta.className = "meta";
    meta.setAttribute("aria-hidden", "true");
    t.row.append(meta);
    add(meta, "span", "name", "You");
    add(meta, "span", "sep", "·");
    time(meta, "", t.at, compactTime(t.at));
    add(meta, "span", "sep", "·");
    add(meta, "span", "path", "/");
    add(meta, "span", "grow");
    if (t.replies.length) {
      const n = add(meta, "span", "count");
      n.innerHTML = dash.replies;
      n.append(String(t.replies.length));
    }
  });
  const word = selected.resolved ? "Resolved" : "Open";
  find(".dstatus").replaceChildren();
  find(".dstatus").insertAdjacentHTML("afterbegin", marker(selected.resolved));
  add(find(".dstatus"), "span", "word", word);
  const ws = find(".status-btn");
  ws.classList.toggle("s-resolved", selected.resolved);
  find(".word", ws).textContent = word;
  for (const id of ["#follow", "#wfollow"]) {
    const b = find(id);
    b.setAttribute(id === "#follow" ? "aria-checked" : "aria-pressed", String(selected.following));
    if (id === "#wfollow") {
      const label = selected.following ? "Unfollow thread" : "Follow thread";
      b.setAttribute("aria-label", label);
      b.title = label;
    }
  }
  showList();
  const verb = selected.resolved ? "Reopen" : "Resolve";
  find("#resolve").innerHTML =
    `${selected.resolved ? dash.reopen : dash.check}<span>${verb}</span>`;
  find("span", find("#wresolve")).textContent = verb;
  // Resolve is the soft green button in both; Reopen is the dashboard's secondary button and the
  // widget's plain one.
  find("#resolve").classList.toggle("resolve", !selected.resolved);
  find("#resolve").classList.toggle("secondary", selected.resolved);
  find("#wresolve").classList.toggle("resolve", !selected.resolved);
  const entries: Entry[] = [{ text: selected.text, at: selected.at }, ...selected.replies];
  const pop = find("#widget");
  pop.replaceChildren();
  for (const e of compact ? entries.slice(0, 1) : entries) widgetEntry(pop, e);
  pop.scrollTop = pop.scrollHeight;
  const conversation = find("#conversation");
  const [first, context, ticks, values, list] = conversation.children as unknown as HTMLElement[];
  if (!first || !context || !ticks || !values || !list) throw new Error("Missing demo thread");
  const head = document.createElement("div");
  dashEntry(head, entries[0] as Entry);
  first.replaceWith(head.firstChild as HTMLElement);
  list.replaceChildren();
  list.hidden = !selected.replies.length;
  for (const e of selected.replies) dashEntry(list, e);
  find("#snippet").textContent = snippet(selected.target);
  find("#selector").textContent = anchorSelector(selected.target);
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
function createThread(anchor: Anchor, text: string, replies: Entry[] = []) {
  const pin = add(marks, "button", "pin");
  add(pin, "span", "pin-face", String(threads.length + 1));
  const row = add(find("#threads"), "button", "row");
  const at = Date.now();
  const t = { ...anchor, text, at, replies, pin, row, resolved: false, following: false };
  threads.push(t);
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
    const at = Date.now();
    const replies: Entry[] =
      seed.id === "here"
        ? [{ text: agentReply, agent: true, at }]
        : seed.id === "host"
          ? [{ text: "Yes. The app serves MCP on /mcp.", at }]
          : [];
    createThread({ ...seed, target: find(`#${seed.id}`), view: viewport() }, seed.text, replies);
  }
  for (const input of document.querySelectorAll<HTMLTextAreaElement>(".reply textarea")) {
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
for (const b of document.querySelectorAll<HTMLElement>("#composer [data-cancel]"))
  b.onclick = cancel;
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
find(".hintbar button").onclick = () => {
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
find("#resolve").onclick = find("#wresolve").onclick = () => {
  selected.resolved = !selected.resolved;
  render();
};
const more = find("#more");
const menu = find("#moremenu");
function showMenu(show: boolean, refocus = false) {
  menu.hidden = !show;
  more.setAttribute("aria-expanded", String(show));
  if (show) find("#follow").focus();
  else if (refocus) more.focus();
}
more.onclick = () => showMenu(more.getAttribute("aria-expanded") !== "true");
menu.onkeydown = (e) => {
  if (e.key === "Escape" || e.key === "Tab") {
    e.preventDefault();
    e.stopPropagation();
    showMenu(false, true);
  }
};
document.addEventListener("pointerdown", (e) => {
  if (!menu.hidden && e.target instanceof Node && !menu.parentElement?.contains(e.target))
    showMenu(false);
});
find("#wfollow").onclick = () => {
  selected.following = !selected.following;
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
  const input = find<HTMLTextAreaElement>("textarea", form);
  const button = find<HTMLButtonElement>("button", form);
  // Grows with its text, up to six lines, like the product's reply fields.
  const fit = () => {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight + 2, 6 * 22 + 16)}px`;
  };
  input.oninput = () => {
    button.disabled = !input.value.trim();
    fit();
  };
  input.onkeydown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      form.requestSubmit();
    }
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!input.value.trim()) return;
    selected.replies.push({ text: input.value.trim(), at: Date.now() });
    input.value = "";
    button.disabled = true;
    fit();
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
  ".reply,.back,#dimensions,#resolve,#reset,#more,.tabs",
))
  control.hidden = false;
reset();
window.addEventListener("resize", layout);
document.fonts.ready.then(layout);
const observer = new ResizeObserver(layout);
for (const el of [here, sheet, app, find("main")]) observer.observe(el);
