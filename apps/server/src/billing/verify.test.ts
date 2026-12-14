import { expect, it } from "vitest";
import { billingEnv } from "../test/cloud";
import { verify } from "./verify";

const time = 1800000000000,
  secret = billingEnv.POLAR_WEBHOOK_SECRET;
const raw = Buffer.from('{"a":1}');
it.each([
  "fT/d8Drrpd6Uku9VsmqrS8jutfC1eTpudDG/gLvsOzA=",
  "o8O9jd9ZCm3AJOVfPYw/ZYq9RcDcuC4tVlucWOjQHm8=",
])("verifies a fixed vector (%s) only for the right bytes, key and time", (sig) => {
  const headers = new Headers({
    "webhook-id": "msg_123",
    "webhook-timestamp": String(time / 1000),
    "webhook-signature": `v1,incorrect v1,${sig}`,
  });
  expect(verify(headers, raw, secret, time)).toBe("msg_123");
  for (const delta of [301000, -301000])
    expect(verify(headers, raw, secret, time + delta)).toBeNull();
  expect(verify(headers, raw, "wrong", time)).toBeNull();
  expect(verify(headers, Buffer.from("{}"), secret, time)).toBeNull();
  expect(verify(new Headers(), raw, secret, time)).toBeNull();
});
