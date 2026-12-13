# Webhooks

A webhook sends a signed HTTP POST to your endpoint when a comment or reply changes. Use it to
post to Slack, start an n8n flow, open a ticket or kick off a CI job.

Webhooks are per project. Organization owners and admins, project admins and the instance admin
manage them under the project's **Integrations** tab. Moderators, reporters and API keys can't.
A project can have up to 10 endpoints.

## Setting one up

1. **Integrations → Add endpoint.** Enter the URL, an optional description and the events you
   want. New endpoints start with `comment.created`, `comment.updated` and `reply.created`.
2. Copy the signing secret (`whsec_…`). You can reveal it again later from the endpoint's page;
   each reveal is written to the audit log.
3. **Send test event.** Overmark sends a `webhook.test` event at once and shows the status code
   and response time.

## Events

| Event             | Sent when                                                                     |
| ----------------- | ----------------------------------------------------------------------------- |
| `comment.created` | Someone leaves a new comment (from the widget, the dashboard, the API or MCP) |
| `comment.updated` | The text, status or assignee changes, or the screenshot is removed            |
| `comment.deleted` | A comment (thread) is deleted                                                 |
| `reply.created`   | Someone replies in a thread                                                   |
| `reply.updated`   | A reply's text is edited                                                      |
| `reply.deleted`   | A reply is deleted                                                            |

Mentions don't have their own event; they arrive inside `comment.created` or `reply.created`.

`comment.updated` carries a `changes` list. One request that changes several fields (say, the
text, the status and the assignee in one `PATCH`) sends one `comment.updated` with three entries:

| `field`      | Other keys                                                                                                                  |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `body`       | none                                                                                                                        |
| `screenshot` | none (the screenshot was removed)                                                                                           |
| `status`     | `from`, `to`: `open`, `in_progress` or `resolved`                                                                           |
| `assignee`   | `from`, `to`: `{ id, name }` or `null`; `cause`: `assign`, or `access_removed` when the assignee lost access to the project |

## Payload

Every event has the same shape. This is a `comment.updated` after an agent resolved a thread:

```json
{
  "type": "comment.updated",
  "timestamp": "2026-11-27T10:15:02.123456Z",
  "data": {
    "eventId": "pEWn2DKNA2oeR3Vz-eel",
    "organization": { "id": "jksIJdeyGdzeBOCFPLgl", "name": "Acme" },
    "project": { "id": "IZ1_SVd_31shymPsHpRs", "name": "Shop" },
    "actor": { "type": "api_key", "id": "uRLgvrUbaTpa9n-9EDp4", "name": "Claude Code" },
    "comment": {
      "id": "mFG83Q1xQDjn_dP8Fy_0",
      "status": "resolved",
      "text": "The checkout button overlaps the total on mobile @Ada",
      "body": "The checkout button overlaps the total on mobile @[user:QhXLnPWeakTzsdbUhOnE]",
      "mentions": [{ "type": "user", "id": "QhXLnPWeakTzsdbUhOnE", "name": "Ada" }],
      "author": { "type": "guest", "id": "PjnJmdqOArFpplcw4HvQ", "name": "Sam" },
      "assignee": { "id": "QhXLnPWeakTzsdbUhOnE", "name": "Ada" },
      "url": "https://shop.example.com/cart?step=2",
      "pageTitle": "Cart",
      "element": {
        "selector": "#checkout > button.primary",
        "xpath": "/html/body/main/div[2]/button",
        "textSnippet": "Checkout",
        "offsetX": 0.42,
        "offsetY": 0.6
      },
      "viewport": { "w": 390, "h": 844, "dpr": 3, "scrollX": 0, "scrollY": 300 },
      "userAgent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) …",
      "metadata": { "mode": "bug" },
      "consoleLogCount": 2,
      "screenshot": {
        "url": "https://feedback.example.com/api/v1/attachments/IIg5nbTdp_742r_jPOIf",
        "width": 1170,
        "height": 2532
      },
      "replyCount": 2,
      "createdAt": "2026-11-27T09:58:41.004211Z",
      "lastActivityAt": "2026-11-27T10:15:02.123456Z",
      "resolvedAt": "2026-11-27T10:15:02.123Z",
      "links": {
        "dashboard": "https://feedback.example.com/c/mFG83Q1xQDjn_dP8Fy_0",
        "site": "https://shop.example.com/cart?step=2#overmark-thread=mFG83Q1xQDjn_dP8Fy_0"
      }
    },
    "reply": null,
    "changes": [{ "field": "status", "from": "open", "to": "resolved" }]
  }
}
```

Notes on the fields:

- `timestamp` is when the change happened. The `webhook-timestamp` header is when this attempt
  was sent.
- `actor.type` is `user`, `guest`, `api_key` or `system` (`id` is `null` for `system`).
- `text` has mentions rendered as `@Name`; `body` has the raw `@[user:<id>]` tokens.
- `element`, `viewport`, `userAgent`, `pageTitle`, `assignee`, `screenshot` and `resolvedAt` can be
  `null`.
- Console log entries are left out; `consoleLogCount` says how many there are. To get them, call
  `GET /api/v1/comments/:id` with an API key (see [API](api.md)). `screenshot.url` needs an API key
  too.
- `reply` is `null` for comment events. For `reply.created` and `reply.updated` it is
  `{ id, text, body, mentions, author, createdAt, editedAt }`; for `reply.deleted` only `{ id }`.
- For `comment.deleted`, `comment` is the thread as it was just before it was deleted.
- A payload is at most 64 KiB. If it would be larger, `text` and `body` of the comment and the
  reply are cut to 2 000 characters and that object gets `"truncated": true`.

The test event looks like this:

```json
{
  "type": "webhook.test",
  "timestamp": "2026-11-27T10:20:00.000Z",
  "data": {
    "project": { "id": "IZ1_SVd_31shymPsHpRs", "name": "Shop" },
    "endpoint": { "id": "vyhT3k_x7jtodko2zVZY" },
    "message": "Test from Overmark"
  }
}
```

## Headers

| Header              | Value                                                                           |
| ------------------- | ------------------------------------------------------------------------------- |
| `content-type`      | `application/json`                                                              |
| `user-agent`        | `Overmark-Webhooks/<version> (+https://overmark.io)`                            |
| `webhook-id`        | Message id (`msg_…`). The same on every retry and on a manual redeliver         |
| `webhook-timestamp` | Unix seconds of this attempt                                                    |
| `webhook-signature` | `v1,<base64 signature>`; two of them, space-separated, during a secret rotation |
| `overmark-event`    | The event type, for routing before you parse the body                           |

## Verifying the signature

Overmark signs requests the [Standard Webhooks](https://www.standardwebhooks.com/) way: the
signature is `base64(HMAC-SHA256(key, "<webhook-id>.<webhook-timestamp>.<raw body>"))`, where
`key` is the base64-decoded part of the secret after `whsec_`.

Verify against the **raw body bytes**, before any JSON parsing. A body that was parsed and
serialised again won't match.

### With `node:crypto`

```js
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyWebhook(secret, headers, body, nowSeconds = Math.floor(Date.now() / 1000)) {
  const id = headers["webhook-id"];
  const timestamp = headers["webhook-timestamp"];
  const signatures = headers["webhook-signature"];
  if (!id || !timestamp || !signatures) return false;
  // Refuse replays: at most 5 minutes off.
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > 300) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest();
  // During a rotation there are two signatures, separated by a space; either may match.
  return signatures.split(" ").some((part) => {
    const [version, value] = part.split(",");
    if (version !== "v1" || !value) return false;
    const given = Buffer.from(value, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}
```

A receiver with `node:http`:

```js
import { createServer } from "node:http";
import { verifyWebhook } from "./verify.js";

const secret = process.env.OVERMARK_WEBHOOK_SECRET;

createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString("utf8");
  if (!verifyWebhook(secret, req.headers, body)) {
    res.writeHead(401).end();
    return;
  }
  const event = JSON.parse(body);
  // Deduplicate on req.headers["webhook-id"]: the same message can arrive more than once.
  console.log(event.type, event.data.comment?.id);
  res.writeHead(204).end();
}).listen(8787);
```

With Express, use `express.raw({ type: "application/json" })` on the webhook route and pass
`req.body.toString("utf8")`.

### With the `standardwebhooks` package

```js
import { Webhook } from "standardwebhooks";

const wh = new Webhook(process.env.OVERMARK_WEBHOOK_SECRET); // the whole whsec_… string
const event = wh.verify(rawBody, headers); // throws if the signature or timestamp is wrong
```

Libraries for other languages are listed on
[standardwebhooks.com](https://www.standardwebhooks.com/).

## Delivery and retries

- A 2xx response within 10 seconds is a success (5 seconds to connect). Overmark reads at most
  1 KiB of the response body and shows it in the delivery log.
- Anything else is a failure: another status, a timeout, a network error, or a redirect.
  **Redirects are never followed**; point the endpoint at the final URL.
- A failed delivery is retried up to 8 attempts in total, after 5 s, 5 min, 30 min, 2 h, 5 h,
  10 h and 10 h (about 28 hours from first to last). On a 429 or 503 a `Retry-After` of up to an
  hour is honoured when it is longer than the next wait.
- After a failed attempt the endpoint is paused for up to 5 minutes before Overmark tries it
  again. One slow endpoint never holds up the others.
- Each endpoint gets one request at a time, oldest first. Order is best effort: if you need the
  latest state, compare `data.comment.lastActivityAt`.
- Delivery is **at least once**. If Overmark crashes after your endpoint answered but before it
  recorded the answer, the message is sent again. Deduplicate on `webhook-id`.
- An endpoint keeps at most 10 000 pending deliveries; beyond that new events for it are dropped
  (and logged) until it catches up.

### Auto-disable

- **410 Gone** turns the endpoint off at once.
- After **72 hours without a success and at least 10 failed attempts**, the endpoint is turned
  off and its pending deliveries are marked failed. The dashboard shows a banner and the audit log
  records it. No email is sent.

To turn it back on, fix the receiver, send a test event, then switch **Send events** on again.
That resets the failure count. Failed deliveries can be sent again one by one with
**Redeliver**, which keeps the original `webhook-id` and body. A test event never changes the
endpoint's state.

### Delivery log

The endpoint's page lists every delivery with its status, HTTP code, response time and attempts,
and for each one the payload, the start of the response and the last error. Deliveries are kept
for 30 days. That includes the payload of comments that were deleted since, so anyone who can
manage webhooks can read them until then.

## Rotating the secret

**Rotate secret** creates a new secret and shows it once. You choose how long the old one stays
valid: immediately, 1 hour, 24 hours (default) or 72 hours. Until then every request carries two
signatures, one per secret, so you can update the receiver without dropping events. The
`node:crypto` example above accepts either.

Secrets are stored encrypted with a key derived from the instance's `AUTH_SECRET`. If the operator
changes `AUTH_SECRET`, deliveries fail with "secret unreadable" until each endpoint's secret is
rotated.

## Which addresses are allowed

Webhooks only go to public addresses, over https:

- The URL must be `https://` (plain `http://` only on a development instance), without a username,
  password or `#fragment`, at most 2 048 characters.
- `localhost` and `*.localhost` are refused.
- Private, loopback, link-local, carrier-grade NAT, cloud metadata (`169.254.169.254`), multicast,
  documentation and other reserved IPv4 and IPv6 ranges are refused, including IPv4 addresses
  hidden in IPv6 forms (mapped, NAT64, 6to4).
- The check runs when the endpoint is saved and again on every send, against the address the
  connection actually uses. A host name that later resolves into your network is refused.

To reach a service next to Overmark, such as n8n in the same Docker network, the instance operator
lists it in `WEBHOOK_ALLOWED_HOSTS` (host names or CIDRs, comma-separated). Allowlisted hosts may
use plain `http://`. It can't be set from the dashboard. See
[SELF-HOSTING.md](../SELF-HOSTING.md#webhooks).

## Managing webhooks over HTTP

The dashboard uses these routes under `/api/v1/projects/:projectId/webhooks`; they need a signed-in
session (API keys get 403). See [API](api.md#webhooks).
