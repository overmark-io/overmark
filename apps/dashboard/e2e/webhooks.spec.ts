import { createHmac } from "node:crypto";
import type { Page } from "@playwright/test";
import {
  apiAs,
  collectErrors,
  expect,
  freshMember,
  freshProject,
  receivedWebhooks,
  signIn,
  test,
} from "./fixtures";

// MCP and webhooks design §6.3 `webhooks.spec`: the Integrations tab against the demo's recording
// receiver (`/hook` 200, `/fail` 500). Add an endpoint, see the secret once, send a test, get a
// signed comment.created, watch a failing endpoint, redeliver, rotate and reveal. Who sees the tab.

/** Standard Webhooks: base64 HMAC-SHA256 over "id.timestamp.body" with the decoded secret. */
function sign(secret: string, id: string, timestamp: string, body: string) {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  return createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
}

/** Waits for the receiver to get a request matching `pick` after `after` (ms). */
async function waitForWebhook(
  pick: (w: Awaited<ReturnType<typeof receivedWebhooks>>[number]) => boolean,
  after: number,
  timeoutMs = 15_000,
) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = (await receivedWebhooks()).filter((w) => w.at >= after && pick(w));
    if (found.length > 0) return found;
    if (Date.now() > deadline) throw new Error("no matching webhook arrived");
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function addEndpoint(page: Page, projectId: string, url: string, description: string) {
  await page.goto(`/p/${projectId}/integrations`);
  await page.getByRole("button", { name: "Add endpoint" }).click();
  const dialog = page.getByRole("dialog", { name: "Add endpoint" });
  await dialog.getByLabel("Endpoint URL").fill(url);
  await dialog.getByLabel("Description").fill(description);
  await dialog.getByRole("button", { name: "Add endpoint" }).click();
  const done = page.getByRole("dialog", { name: "Endpoint added" });
  const secret = await done.getByRole("textbox", { name: "Signing secret" }).inputValue();
  expect(secret).toMatch(/^whsec_/);
  return { done, secret };
}

test.describe("Integrations: webhooks @cross", () => {
  test("add, test, a signed comment.created, redeliver, rotate and reveal", async ({
    page,
    state,
  }) => {
    test.slow();
    // The one 400 is the refused private address below, on purpose.
    const errors = collectErrors(page, [/status of 400/]);
    const project = await freshProject(page, state);
    await signIn(page, state.people.owner, state.password);
    await page.goto(`/p/${project.id}/comments`);
    await page
      .getByRole("navigation", { name: "Project" })
      .getByRole("link", { name: "Integrations" })
      .click();
    await expect(page.getByText(/No webhooks\./)).toBeVisible();

    // A private address is refused on the URL field (the demo allows only 127.0.0.1).
    await page.getByRole("button", { name: "Add endpoint" }).click();
    const form = page.getByRole("dialog", { name: "Add endpoint" });
    await expect(form.getByRole("checkbox", { name: /Comment created/ })).toBeChecked();
    await expect(form.getByRole("checkbox", { name: /Comment changed/ })).toBeChecked();
    await expect(form.getByRole("checkbox", { name: /Reply created/ })).toBeChecked();
    await expect(form.getByRole("checkbox", { name: /Comment deleted/ })).not.toBeChecked();
    await form.getByLabel("Endpoint URL").fill("http://10.1.2.3/hook");
    await form.getByRole("button", { name: "Add endpoint" }).click();
    await expect(form.getByLabel("Endpoint URL")).toHaveAttribute("aria-invalid", "true");
    await form.getByRole("button", { name: "Cancel" }).click();

    const hookUrl = `${state.webhooks.base}/hook`;
    const { done, secret } = await addEndpoint(page, project.id, hookUrl, "E2E receiver");
    const before = Date.now();
    await done.getByRole("button", { name: "Send test event" }).click();
    await expect(done.getByText(/^Test delivered: 200 in \d+ ms$/)).toBeVisible({
      timeout: 15_000,
    });
    const [test1] = await waitForWebhook(
      (w) => w.headers["overmark-event"] === "webhook.test" && w.body.includes(project.id),
      before,
    );
    if (!test1) throw new Error("no test request");
    const sig = sign(
      secret,
      test1.headers["webhook-id"] ?? "",
      test1.headers["webhook-timestamp"] ?? "",
      test1.body,
    );
    expect(test1.headers["webhook-signature"]).toBe(`v1,${sig}`);
    await done.getByRole("button", { name: "Done" }).click();
    await expect(done).toHaveCount(0);
    expect(await page.content()).not.toContain(secret);

    // The row: URL, events, Active.
    const row = page.getByRole("row", { name: /E2E receiver/ });
    await expect(row.getByText("Active")).toBeVisible();
    await expect(row.getByText("comment.created")).toBeVisible();

    // A new comment arrives signed, as comment.created, with the comment in it.
    const owner = await apiAs(page, state, state.people.owner);
    const afterComment = Date.now();
    const { comment } = (await owner.post(`/projects/${project.id}/comments`, {
      body: "Webhook e2e: the footer overlaps.",
      url: `${state.host}/plain`,
    })) as { comment: { id: string } };
    await owner.close();
    const [created] = await waitForWebhook(
      (w) => w.headers["overmark-event"] === "comment.created" && w.body.includes(comment.id),
      afterComment,
    );
    if (!created) throw new Error("no comment.created");
    expect(created.headers["webhook-signature"]).toBe(
      `v1,${sign(secret, created.headers["webhook-id"] ?? "", created.headers["webhook-timestamp"] ?? "", created.body)}`,
    );
    const payload = JSON.parse(created.body) as {
      type: string;
      data: { project: { id: string }; comment: { id: string; text: string } };
    };
    expect(payload.type).toBe("comment.created");
    expect(payload.data.project.id).toBe(project.id);
    expect(payload.data.comment.text).toBe("Webhook e2e: the footer overlaps.");

    // Detail: deliveries show it; the test one is marked; Redeliver keeps the message id.
    await row.getByRole("link").click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("127.0.0.1");
    const deliveries = page.getByRole("region", { name: "Deliveries" });
    await expect(deliveries.getByRole("row", { name: /comment\.created/ })).toBeVisible();
    const testRow = deliveries.getByRole("row", { name: /webhook\.test/ });
    await expect(testRow.getByText("Test", { exact: true })).toBeVisible();
    await expect(testRow.getByText("Delivered")).toBeVisible();
    await testRow.getByRole("button", { name: /^Details of webhook\.test/ }).click();
    await expect(deliveries.getByText(/"type": "webhook.test"/)).toBeVisible();
    const beforeRedeliver = Date.now();
    await deliveries.getByRole("button", { name: "Redeliver" }).click();
    await expect(page.getByText("Queued for redelivery")).toBeVisible();
    const [again] = await waitForWebhook(
      (w) => w.headers["webhook-id"] === test1.headers["webhook-id"],
      beforeRedeliver,
    );
    expect(again?.body).toBe(test1.body);
    await expect(deliveries.getByText("Redelivery")).toBeVisible({ timeout: 15_000 });

    // Send test from the detail page: a toast with status and time, the list refreshes.
    await page.getByRole("button", { name: "Send test event" }).click();
    await expect(page.getByText(/^Test delivered: 200 in \d+ ms$/)).toBeVisible({
      timeout: 15_000,
    });

    // Reveal asks first and shows the same secret; leaving hides it.
    await page.getByRole("button", { name: "Reveal" }).click();
    const confirm = page.getByRole("alertdialog", { name: "Reveal the signing secret?" });
    await expect(
      confirm.getByText("Anyone who sees the secret can forge events. Reveal it?"),
    ).toBeVisible();
    await confirm.getByRole("button", { name: "Reveal secret" }).click();
    await expect(page.getByRole("textbox", { name: "Signing secret" })).toHaveValue(secret);

    // Rotate at once: the new secret signs alone from now on.
    await page.getByRole("button", { name: "Hide secret" }).click();
    await page.getByRole("button", { name: "Rotate secret" }).click();
    const rotate = page.getByRole("dialog", { name: "Rotate secret" });
    await expect(rotate.getByLabel("Old secret stops working")).toHaveValue("24");
    await rotate.getByLabel("Old secret stops working").selectOption("0");
    await rotate.getByRole("button", { name: "Rotate secret" }).click();
    const rotated = page.getByRole("dialog", { name: "Secret rotated" });
    const fresh = await rotated.getByRole("textbox", { name: "New signing secret" }).inputValue();
    expect(fresh).toMatch(/^whsec_/);
    expect(fresh).not.toBe(secret);
    await rotated.getByRole("button", { name: "Done" }).click();
    await expect(rotated).toHaveCount(0);
    expect(await page.content()).not.toContain(fresh);
    const beforeRotated = Date.now();
    await page.getByRole("button", { name: "Send test event" }).click();
    const [signedNew] = await waitForWebhook(
      (w) => w.headers["overmark-event"] === "webhook.test" && w.body.includes(project.id),
      beforeRotated,
    );
    if (!signedNew) throw new Error("no test after rotation");
    expect(signedNew.headers["webhook-signature"]).toBe(
      `v1,${sign(fresh, signedNew.headers["webhook-id"] ?? "", signedNew.headers["webhook-timestamp"] ?? "", signedNew.body)}`,
    );

    // The audit log says it in words.
    await page.goto(`/o/${state.orgs.demo}/settings/audit`);
    await expect(page.getByText("rotated a webhook secret").first()).toBeVisible();
    await expect(page.getByText("revealed a webhook secret").first()).toBeVisible();
    await expect(page.getByText("added a webhook").first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("a failing endpoint says so; a failed test shows the answer; delete by host", async ({
    page,
    state,
  }) => {
    test.slow();
    const project = await freshProject(page, state);
    await signIn(page, state.people.owner, state.password);
    const { done } = await addEndpoint(page, project.id, `${state.webhooks.base}/fail`, "Broken");
    await done.getByRole("button", { name: "Send test event" }).click();
    await expect(
      done.getByText("Test failed: the endpoint answered 500", { exact: false }),
    ).toBeVisible({
      timeout: 15_000,
    });
    await done.getByRole("button", { name: "Open endpoint" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("/fail");
    // A test never counts as a failure (deviation A2-10): still Active.
    await expect(page.getByText("Active", { exact: true })).toBeVisible();

    // A real event that fails marks the endpoint failing.
    const owner = await apiAs(page, state, state.people.owner);
    await owner.post(`/projects/${project.id}/comments`, {
      body: "This one goes to a broken endpoint.",
      url: `${state.host}/plain`,
    });
    await owner.close();
    await expect
      .poll(
        async () => {
          await page.reload();
          await expect(page.getByRole("region", { name: "Deliveries" })).toBeVisible();
          return page.getByText(/^Failing since /).count();
        },
        { timeout: 20_000, intervals: [1000] },
      )
      .toBeGreaterThan(0);
    const deliveries = page.getByRole("region", { name: "Deliveries" });
    await deliveries.getByRole("button", { name: "Failed", exact: true }).click();
    const failedTest = deliveries.getByRole("row", { name: /webhook\.test/ });
    await expect(failedTest.getByText("500")).toBeVisible();
    await failedTest.getByRole("button", { name: /^Details of/ }).click();
    await expect(deliveries.getByText("the demo receiver fails on purpose")).toBeVisible();
    await deliveries.getByRole("button", { name: "Pending", exact: true }).click();
    await expect(deliveries.getByText("Retrying")).toBeVisible();

    // Turn it off: the pending retry is dropped and the chip says Disabled.
    await page.getByRole("switch", { name: "Send events" }).click();
    await expect(page.getByText("Webhook turned off")).toBeVisible();
    await expect(page.getByText("Disabled", { exact: true })).toBeVisible();

    // Delete asks for the host.
    await page.getByRole("button", { name: "Delete webhook" }).click();
    const confirm = page.getByRole("alertdialog", { name: "Delete this webhook?" });
    const go = confirm.getByRole("button", { name: "Delete webhook" });
    await expect(go).toBeDisabled();
    await confirm.getByRole("textbox").fill(new URL(state.webhooks.base).host);
    await go.click();
    await expect(page).toHaveURL(new RegExp(`/p/${project.id}/integrations$`));
    await expect(page.getByText(/No webhooks\./)).toBeVisible();
  });

  test("a project admin sees Integrations; a moderator doesn't", async ({ page, state }) => {
    await signIn(page, state.people.padmin, state.password);
    await page.goto(`/p/${state.projects.shop.id}/comments`);
    await page
      .getByRole("navigation", { name: "Project" })
      .getByRole("link", { name: "Integrations" })
      .click();
    await expect(page.getByRole("row", { name: /Demo receiver/ })).toBeVisible();
    const member = await freshMember(page, state, state.projects.shop.id, "moderator");
    // Joining navigates here after the toast. A second navigation can race that one in WebKit.
    await expect(member.page).toHaveURL(`${state.instance}/p/${state.projects.shop.id}/comments`);
    await expect(member.page.getByRole("navigation", { name: "Project" })).toBeVisible();
    await expect(
      member.page
        .getByRole("navigation", { name: "Project" })
        .getByRole("link", { name: "Integrations" }),
    ).toHaveCount(0);
    await member.page.goto(`/p/${state.projects.shop.id}/integrations`);
    await expect(member.page.getByText("You don’t have access to this.")).toBeVisible();
    await member.page.context().close();
  });
});
