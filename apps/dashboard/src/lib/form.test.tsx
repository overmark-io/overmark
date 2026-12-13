// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { ApiFailure } from "../api/client";
import { SERVER_FIELD_TEXT, type UseForm, useForm } from "./form";

// Dashboard design §2.5: schema issues to fields, server validation issues to fields, a second
// submit while pending is ignored, errors only after the first submit.

const schema = z.object({
  email: z.string().email("Enter an email address like name@example.com"),
  name: z.string().min(1, "Enter your name."),
});

function Harness({
  submit,
  expose,
}: {
  submit: (d: unknown) => Promise<unknown>;
  expose: (f: UseForm<{ email: string; name: string }>) => void;
}) {
  const form = useForm({ schema, initial: { email: "", name: "" }, submit });
  expose(form);
  return (
    <form onSubmit={form.onSubmit}>
      <input
        aria-label="email"
        value={form.values.email}
        onChange={(e) => form.set("email", e.target.value)}
        onBlur={() => form.touch("email")}
      />
      <input
        aria-label="name"
        value={form.values.name}
        onChange={(e) => form.set("name", e.target.value)}
      />
      <span data-testid="email-error">{form.errors.email ?? ""}</span>
      <span data-testid="name-error">{form.errors.name ?? ""}</span>
      <span data-testid="form-error">{form.formError ?? ""}</span>
      <button type="submit">Go</button>
    </form>
  );
}

afterEach(cleanup);

describe("useForm", () => {
  it("no error while typing first; issues on submit; fixed fields clear as you type", async () => {
    const user = userEvent.setup();
    let form!: UseForm<{ email: string; name: string }>;
    render(<Harness submit={async () => {}} expose={(f) => (form = f)} />);
    await user.type(screen.getByLabelText("email"), "x");
    await user.tab();
    expect(screen.getByTestId("email-error").textContent).toBe("");
    await user.click(screen.getByText("Go"));
    expect(screen.getByTestId("email-error").textContent).toBe(
      "Enter an email address like name@example.com",
    );
    expect(screen.getByTestId("name-error").textContent).toBe("Enter your name.");
    await user.type(screen.getByLabelText("email"), "@y.test");
    expect(screen.getByTestId("email-error").textContent).toBe("");
    expect(form.submitting).toBe(false);
  });

  it("maps a server validation failure to its fields, anything else to the form", async () => {
    const user = userEvent.setup();
    let fail: unknown = new ApiFailure({
      status: 400,
      code: "validation",
      details: { issues: [{ path: ["name"], message: "SERVER FIELD MESSAGE" }] },
    });
    render(
      <Harness
        submit={async () => {
          throw fail;
        }}
        expose={() => {}}
      />,
    );
    await user.type(screen.getByLabelText("email"), "a@b.test");
    await user.type(screen.getByLabelText("name"), "N");
    await user.click(screen.getByText("Go"));
    // The server's own text is never shown (§4.2, review L2): the field gets the SPA's line.
    expect(screen.getByTestId("name-error").textContent).toBe(SERVER_FIELD_TEXT);
    expect(document.body.textContent).not.toContain("SERVER FIELD MESSAGE");
    fail = new ApiFailure({ status: 403, code: "csrf" });
    await user.click(screen.getByText("Go"));
    expect(screen.getByTestId("form-error").textContent).toBe(
      "This request was blocked. Reload the page and try again.",
    );
  });

  it("ignores a second submit while the first is pending", async () => {
    const user = userEvent.setup();
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    render(
      <Harness
        submit={async () => {
          calls++;
          await gate;
        }}
        expose={() => {}}
      />,
    );
    await user.type(screen.getByLabelText("email"), "a@b.test");
    await user.type(screen.getByLabelText("name"), "N");
    await user.click(screen.getByText("Go"));
    await user.click(screen.getByText("Go"));
    await act(async () => release());
    expect(calls).toBe(1);
  });
});
