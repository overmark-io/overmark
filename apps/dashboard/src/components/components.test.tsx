// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installDomPolyfills } from "../test/server";
import { Button } from "./button";
import { CheckboxField } from "./checkbox-field";
import { CodeValue } from "./code-value";
import { ConfirmDialog } from "./confirm-dialog";
import { CodeBlock, CopyField } from "./copy-field";
import { Disclosure } from "./disclosure";
import { RadioField } from "./fields";
import { RowMenu } from "./row-menu";
import { SwitchField } from "./switch-field";
import { TextField } from "./text-field";
import { Toaster, useToast } from "./toast";

// Restyle design §10.2: the shared components keep the behaviour the old primitives had (field
// wiring, pending buttons) and fix the review's findings (B4 type-to-confirm reset, toasts).

beforeAll(installDomPolyfills);
afterEach(cleanup);

describe("TextField", () => {
  it("label focuses the input; the error replaces the description; error sets aria-invalid", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<TextField label="Email" description="Work address." />);
    await user.click(screen.getByText("Email"));
    const input = screen.getByLabelText("Email");
    expect(document.activeElement).toBe(input);
    const texts = () =>
      (input.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent);
    expect(input.getAttribute("aria-invalid")).toBeNull();
    expect(texts()).toEqual(["Work address."]);
    rerender(
      <TextField label="Email" description="Work address." error="Enter an email address." />,
    );
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(texts()).toEqual(["Enter an email address."]);
    expect(screen.queryByText("Work address.")).toBeNull();
  });
});

describe("CheckboxField", () => {
  it("the whole row is the label and toggles the checkbox", async () => {
    const user = userEvent.setup();
    const changes: boolean[] = [];
    render(
      <CheckboxField
        label="Sign out of other devices"
        defaultChecked
        onCheckedChange={(c) => changes.push(c === true)}
      />,
    );
    const box = screen.getByRole("checkbox", { name: "Sign out of other devices" });
    expect(box.getAttribute("aria-checked")).toBe("true");
    await user.click(screen.getByText("Sign out of other devices"));
    expect(box.getAttribute("aria-checked")).toBe("false");
    expect(changes).toEqual([false]);
  });
});

describe("Button", () => {
  it("a pending button says so, stays focusable and ignores clicks", async () => {
    const user = userEvent.setup();
    let n = 0;
    render(
      <Button pending pendingLabel="Saving…" onClick={() => n++}>
        Save
      </Button>,
    );
    const b = screen.getByRole("button", { name: "Saving…" });
    expect(b.getAttribute("aria-disabled")).toBe("true");
    expect(b.hasAttribute("disabled")).toBe(false);
    expect(b.getAttribute("type")).toBe("button");
    await user.click(b);
    expect(n).toBe(0);
  });
});

function ConfirmHarness({ onConfirm }: { onConfirm: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Delete project
      </button>
      <ConfirmDialog
        open={open}
        onClose={() => setOpen(false)}
        title="Delete Shop?"
        confirmLabel="Delete project"
        onConfirm={onConfirm}
        typeToConfirm="Shop"
      >
        <p>Its comments go with it.</p>
      </ConfirmDialog>
    </>
  );
}

describe("ConfirmDialog", () => {
  it("focuses Cancel; the danger button waits for the exact name; Cancel resets the text (B4)", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(<ConfirmHarness onConfirm={onConfirm} />);
    const opener = screen.getByRole("button", { name: "Delete project" });
    await user.click(opener);
    await screen.findByRole("alertdialog", { name: "Delete Shop?" });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" })),
    );
    const danger = () =>
      screen
        .getAllByRole("button", { name: "Delete project" })
        .find((b) => screen.getByRole("alertdialog").contains(b));
    expect(danger()?.getAttribute("aria-disabled")).toBe("true");
    await user.type(screen.getByRole("textbox"), "Shop");
    expect(danger()?.getAttribute("aria-disabled")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(document.activeElement).toBe(opener);
    // Reopened: empty and disabled again.
    await user.click(opener);
    await screen.findByRole("alertdialog", { name: "Delete Shop?" });
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("");
    expect(danger()?.getAttribute("aria-disabled")).toBe("true");
    await user.click(danger() as HTMLElement);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

describe("RowMenu", () => {
  it("opens from the keyboard on first use and returns focus after Escape", async () => {
    const user = userEvent.setup();
    render(
      <RowMenu label="Thread actions">
        {({ DropdownMenuItem }) => <DropdownMenuItem>Mark as read</DropdownMenuItem>}
      </RowMenu>,
    );
    const trigger = () => screen.getByRole("button", { name: "Thread actions" });
    await user.tab();
    expect(document.activeElement).toBe(trigger());
    for (const key of ["{Enter}", "{ArrowDown}"]) {
      await user.keyboard(key);
      const item = await screen.findByRole("menuitem", { name: "Mark as read" });
      await waitFor(() => expect(document.activeElement).toBe(item));
      await user.keyboard("{Escape}");
      await waitFor(() => expect(document.activeElement).toBe(trigger()));
    }
  });
});

function ToastHarness() {
  const toast = useToast();
  return (
    <button type="button" onClick={() => toast("Name saved")}>
      Save
    </button>
  );
}

describe("Toast", () => {
  it("shows the text once in a polite region and goes after its time", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(
        <Toaster>
          <ToastHarness />
        </Toaster>,
      );
      await user.click(screen.getByRole("button", { name: "Save" }));
      const list = document.querySelector("[data-slot=toast-viewport]") as HTMLElement;
      expect(list.getAttribute("aria-live")).toBe("polite");
      await waitFor(() => expect(list.textContent).toBe("Name saved"));
      expect(screen.getAllByText("Name saved")).toHaveLength(1);
      await act(async () => {
        vi.advanceTimersByTime(3000);
      });
      await act(async () => {
        vi.advanceTimersByTime(400);
      });
      await waitFor(() => expect(screen.queryByText("Name saved")).toBeNull());
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Disclosure (visual review B1)", () => {
  it("a button that says whether it is open, with a drawn chevron; closed by default", async () => {
    const user = userEvent.setup();
    render(
      <Disclosure label="Element details">
        <p>Selector</p>
      </Disclosure>,
    );
    const trigger = screen.getByRole("button", { name: "Element details" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    // The affordance is drawn, not the platform's list marker (which `display: flex` removed).
    expect(trigger.querySelector("svg")).not.toBeNull();
    expect(screen.queryByText("Selector")).toBeNull();
    await user.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Selector")).toBeTruthy();
    expect(document.querySelector("details, summary")).toBeNull();
  });
});

describe("CodeValue", () => {
  it("renders the value as text and copies it, saying so politely", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const value = '<img src=x onerror="window.__xss=1"> #a > b';
    const { container } = render(<CodeValue copyLabel="Copy selector">{value}</CodeValue>);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText(value)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Copy selector" }));
    expect(writeText).toHaveBeenCalledWith(value);
    expect(await screen.findByText("Copied")).toBeTruthy();
  });

  it("says so when the clipboard refuses", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<CodeValue copyLabel="Copy XPath">{"//div"}</CodeValue>);
    await user.click(screen.getByRole("button", { name: "Copy XPath" }));
    expect(await screen.findByText(/Couldn’t copy/)).toBeTruthy();
  });
});

describe("CopyField", () => {
  it("copies and announces it (review S5)", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(
      <CopyField
        label="Invite link"
        value="https://x.test/invite#omi_a"
        copyLabel="Copy invite link"
      />,
    );
    const field = screen.getByLabelText("Invite link") as HTMLInputElement;
    expect(field.value).toBe("https://x.test/invite#omi_a");
    expect(field.readOnly).toBe(true);
    expect(screen.getByRole("status").textContent).toBe("");
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(writeText).toHaveBeenCalledWith("https://x.test/invite#omi_a");
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Copied"));
    expect(screen.getByRole("status").getAttribute("aria-live")).toBe("polite");
  });

  it("selects the text and says so when the clipboard refuses", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<CopyField label="API key" value="omk_secret" copyLabel="Copy API key" />);
    const field = screen.getByLabelText("API key") as HTMLInputElement;
    await user.click(screen.getByRole("button", { name: "Copy API key" }));
    expect(await screen.findByText(/Couldn’t copy/)).toBeTruthy();
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe("omk_secret".length);
  });
});

describe("CodeBlock", () => {
  it("shows the code as text, copies it and announces it (review S5)", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const snippet = '<script src="https://x.test/w.js" data-project="pk_a" defer></script>';
    const { container } = render(
      <CodeBlock label="Script tag" value={snippet} copyLabel="Copy snippet" />,
    );
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("code")?.textContent).toBe(snippet);
    await user.click(screen.getByRole("button", { name: "Copy snippet" }));
    expect(writeText).toHaveBeenCalledWith(snippet);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Copied"));
  });

  it("says so when the clipboard refuses", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<CodeBlock label="Script tag" value="<script></script>" copyLabel="Copy snippet" />);
    await user.click(screen.getByRole("button", { name: "Copy snippet" }));
    expect(await screen.findByText(/Couldn’t copy/)).toBeTruthy();
  });
});

describe("RadioField and SwitchField", () => {
  it("the whole row is the label; rows are 40 px tall, 44 px on coarse pointers (code B1, B2)", async () => {
    const user = userEvent.setup();
    const picks: string[] = [];
    render(
      <>
        <RadioField
          legend="Invite"
          value="email"
          onValueChange={(v) => picks.push(v)}
          options={[
            { value: "email", label: "By email" },
            { value: "link", label: "By link", description: "Anyone who has it can join." },
          ]}
        />
        <SwitchField label="Unread only" checked={false} onCheckedChange={() => {}} />
      </>,
    );
    await user.click(screen.getByText("By link"));
    expect(picks).toEqual(["link"]);
    const radio = screen.getByRole("radio", { name: "By link" });
    expect(document.getElementById(radio.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      "Anyone who has it can join.",
    );
    for (const row of [screen.getByText("By email"), screen.getByText("Unread only")]) {
      const label = row.closest("label") as HTMLElement;
      expect(label.className).toMatch(/\bmin-h-10\b/);
      expect(label.className).toMatch(/\bcoarse:min-h-11\b/);
    }
    expect(screen.getByRole("switch", { name: "Unread only" })).toBeTruthy();
  });
});
