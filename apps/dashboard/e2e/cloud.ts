import { fork } from "node:child_process";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";

export async function cloudWorld() {
  const worker = fork("src/test/cloud-browser.ts", [], {
    cwd: resolve(import.meta.dirname, "../../server"),
    execArgv: ["--import", "tsx"],
  });
  const exited = once(worker, "exit");
  const [state] = await Promise.race([
    once(worker, "message"),
    exited.then(() => {
      throw new Error("Cloud fixture exited before startup");
    }),
  ]);
  const { base, password, org, project, comment, checkout } = state as Record<
    "base" | "password" | "org" | "project" | "comment" | "checkout",
    string
  >;
  return {
    base,
    password,
    org,
    checkout,
    projects: `${base}/o/${org}/projects`,
    billing: `${base}/o/${org}/settings/billing`,
    thread: `${base}/p/${project}/comments/${comment}`,
    async command(name: "mail" | "extra" | "paid" | "end" | "confirmed" | "succeeded") {
      worker.send(name);
      return (await once(worker, "message"))[0] as string;
    },
    async login(page: Page, email = "owner@x.test") {
      const r = await page.request.post(`${base}/api/auth/sign-in/email`, {
        data: { email, password },
        headers: { origin: base },
      });
      if (!r.ok()) throw new Error(`Login ${r.status()}`);
    },
    async close() {
      if (worker.connected) worker.disconnect();
      await exited;
    },
  };
}
export function otp(secret: string) {
  const bits = [...secret.replace(/=+$/, "")]
    .map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => Number.parseInt(b, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const digest = createHmac("sha1", key).update(step).digest();
  return String((digest.readUInt32BE(digest.readUInt8(19) & 15) & 0x7fffffff) % 1000000).padStart(
    6,
    "0",
  );
}
