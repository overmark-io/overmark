# REST API

Everything the dashboard and the widget do goes through a JSON API under `/api/v1` on your
instance. This page covers what you need to script against it with an API key, plus an outline of
the rest. For coding agents, [MCP](mcp.md) is usually the easier way in; it calls the same code.

The API has no version promise yet: Overmark is in early development and routes may change
between releases. Breaking changes will be listed in the release notes.

## Authentication

| Credential             | Who uses it                        | How it is sent                                       |
| ---------------------- | ---------------------------------- | ---------------------------------------------------- |
| API key (`omk_…`)      | Scripts, CI, agents                | `Authorization: Bearer omk_…` or `x-api-key: omk_…`  |
| Session cookie         | The dashboard                      | Cookie, set by signing in at `/api/auth/*`           |
| Guest token (`omg_…`)  | The widget, for invited guests     | `Authorization: Bearer omg_…`                        |
| Widget token (`omw_…`) | The widget, for signed-in accounts | `Authorization: Bearer omw_…`, only on `/api/v1/w/*` |

**API keys** belong to an organization. Owners and admins create them under **Organization
settings → API keys** (or **Agents (MCP)**). A key is read-write or read-only, may be limited to
some projects, and may expire after 1 to 365 days. The key is shown once.

What a key can do:

- Read projects, comments, replies, screenshots and the people of a project.
- With a read-write key: create comments, upload screenshots, reply, change status and assignee,
  edit and delete comments and replies, remove screenshots. These count as moderator actions on
  the key's projects. Replies and comments appear under the key's name.
- Not: manage the organization, members, invites, projects' settings, API keys or webhooks; follow
  threads or use the inbox (a key isn't a person); use the widget API.

A read-only key that tries to write gets 403 `read_only`.

Cookie-authenticated writes must send an `Origin` equal to the instance's own (403 `csrf`
otherwise). Requests with an API key or a bearer token are exempt.

```sh
curl -s https://feedback.example.com/api/v1/me \
  -H "Authorization: Bearer omk_your_key_here"
```

## Requests and responses

- Bodies are JSON with `Content-Type: application/json`, at most 64 KiB. Screenshot uploads are the
  exception (raw image bytes, up to 2 MiB).
- Unknown fields in a body or query are refused (400 `validation`).
- Ids are opaque strings of letters, digits, `-` and `_` (at most 64 characters). Times are ISO 8601 in UTC;
  `lastActivityAt` and `createdAt` of comments have microsecond precision.
- Responses carry `Cache-Control: no-store` unless noted.

## Errors

Every error has the same body:

```json
{
  "error": {
    "code": "validation",
    "message": "Invalid request body.",
    "details": { "issues": [{ "path": ["status"], "message": "Invalid option" }] }
  }
}
```

| Status | Codes                                                                                                                                                           |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `validation` (`details.issues` lists the fields)                                                                                                                |
| 401    | `unauthenticated`, `invalid_api_key`, `sign_in_required`                                                                                                        |
| 402    | `plan_limit_reached` (hosted cloud only)                                                                                                                        |
| 403    | `forbidden`, `read_only`, `csrf`, `origin_not_allowed`, `captcha_required`, `screenshots_off`, `storage_off`, `invite_email_mismatch`, `fresh_session_required` |
| 404    | `not_found`, `invite_not_found`, `email_disabled`                                                                                                               |
| 408    | The request didn't arrive in full within 15 s                                                                                                                   |
| 409    | `conflict`, `slug_taken`, `owner_required`, `already_member`, `limit_reached`                                                                                   |
| 410    | `invite_unavailable`                                                                                                                                            |
| 413    | `payload_too_large`                                                                                                                                             |
| 415    | `unsupported_media_type`                                                                                                                                        |
| 429    | `rate_limited`, with `Retry-After`                                                                                                                              |
| 500    | `internal`                                                                                                                                                      |
| 503    | `busy` (database lock or timeout; retry after `Retry-After`), `storage_unavailable`                                                                             |

Something you can't see is 404, not 403: a comment in another organization looks the same as one
that doesn't exist.

## Rate limits

Limits are per process and reset every window. Each 429 carries `Retry-After` in seconds.

| What                          | Limit                                      |
| ----------------------------- | ------------------------------------------ |
| Any request with an API key   | 600 per minute per key                     |
| Comment search (`q=`)         | 30 per minute per caller, keys included    |
| New mentions                  | 60 people per hour per caller              |
| Screenshot reads              | 600 per minute per caller                  |
| Screenshot uploads            | 40 MiB per hour per caller                 |
| Webhook changes / test sends  | 60 per 10 minutes / 10 per minute per user |
| Failed `/mcp` authentications | 30 per minute per IP address               |

Signed-in people and guests have further limits on comment reads (300 per minute) and writes (20
per minute); API keys are exempt from those two. The widget API has its own limits per visitor
address, per guest and per project.

## Pagination

Lists that can grow use keyset cursors. A response has `items` and `nextCursor`; pass
`cursor=<nextCursor>` to get the next page, and stop when it is `null`. Cursors are opaque.

```sh
curl -s "https://feedback.example.com/api/v1/projects/$PROJECT/comments?status=open&limit=20" \
  -H "Authorization: Bearer $OVERMARK_API_KEY"
# → { "items": [ … ], "nextCursor": "MjAyNi0xMS0yN1QxMDoxNTowMi4xMjM0NTZafGFiYw" }
```

## Projects

| Route                             | Notes                                                                                                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /projects`                   | Projects the caller can see. `?organizationId=` narrows it. Each has `id`, `organizationId`, `name`, `publicKey`, `allowedDomains`, `settings`, `role`, `can` |
| `GET /projects/:projectId`        | One project                                                                                                                                                   |
| `GET /projects/:projectId/people` | People who can be mentioned or assigned: `?q=`, `?type=user\|guest`, `?limit=` (≤ 20)                                                                         |

Creating, changing and deleting projects, members, invites and branding is dashboard-only (session
cookie); see the [outline](#everything-else) below.

## Comments

### List

`GET /projects/:projectId/comments`

| Query             | Meaning                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------ |
| `status`          | Comma list of `open`, `in_progress`, `resolved`. Default: all                                    |
| `url`             | A page URL; matches threads on the same path                                                     |
| `match`           | `path` (default) or `exact` (path and query string)                                              |
| `assignee`        | `me`, `none` or a user id                                                                        |
| `author`          | `me` or `<type>:<id>` (`user`, `guest`, `api_key`)                                               |
| `q`               | Text search in the comment body, 2–100 characters                                                |
| `since`           | ISO date-time; only threads with activity after it (`lastActivityAt > since`). Handy for polling |
| `cursor`, `limit` | Pagination; `limit` 1–100, default 50                                                            |

Sorted newest first by creation time. Each item is a comment (see below) without `userAgent`,
`consoleLogs` and `metadata`.

`GET /projects/:projectId/comments/counts` returns `{ open, inProgress, resolved }`.

### Get

`GET /comments/:commentId` returns `{ comment, replies }`:

```json
{
  "comment": {
    "id": "Hk3v9Qx2LmT7wRb1Zp0a",
    "projectId": "IZ1_SVd_31shymPsHpRs",
    "author": { "type": "guest", "id": "…", "name": "Sam" },
    "body": "The checkout button overlaps the total @[user:…]",
    "mentions": [{ "type": "user", "id": "…", "name": "Ada", "staff": true }],
    "status": "open",
    "assignee": null,
    "resolvedAt": null,
    "resolvedBy": null,
    "url": "https://shop.example.com/cart?step=2",
    "urlOrigin": "https://shop.example.com",
    "urlPath": "/cart",
    "pageTitle": "Cart",
    "anchor": {
      "selector": "#checkout > button.primary",
      "xpath": "/html/body/main/div[2]/button",
      "textSnippet": "Checkout",
      "offsetX": 0.42,
      "offsetY": 0.6
    },
    "viewport": { "w": 390, "h": 844, "dpr": 3, "scrollX": 0, "scrollY": 300 },
    "replyCount": 0,
    "lastActivityAt": "2026-11-27T09:58:41.004211Z",
    "createdAt": "2026-11-27T09:58:41.004211Z",
    "editedAt": null,
    "editedBy": null,
    "unread": null,
    "following": null,
    "canManage": true,
    "screenshot": {
      "id": "…",
      "url": "https://feedback.example.com/api/v1/attachments/…",
      "contentType": "image/webp",
      "width": 1170,
      "height": 2532,
      "size": 183422,
      "highlight": { "x": 0.1, "y": 0.62, "w": 0.8, "h": 0.05 },
      "point": { "x": 0.44, "y": 0.64 },
      "createdAt": "2026-11-27T09:58:40.512Z"
    },
    "userAgent": "Mozilla/5.0 …",
    "consoleLogs": [{ "level": "error", "message": "TypeError: …", "source": "app.js:12:5" }],
    "metadata": { "mode": "bug" }
  },
  "replies": []
}
```

`unread` and `following` are `null` for API keys. Replies are oldest first, each
`{ id, commentId, author, body, mentions, createdAt, editedAt, editedBy, canManage }`.

### Create

`POST /projects/:projectId/comments`

| Field         | Required | Notes                                                                           |
| ------------- | -------- | ------------------------------------------------------------------------------- |
| `body`        | yes      | 1–10 000 characters; mentions as `@[user:<id>]` (from `/people`)                |
| `url`         | yes      | The page, on one of the project's allowed domains                               |
| `pageTitle`   | no       | ≤ 300 characters                                                                |
| `anchor`      | no       | `{ selector, xpath, textSnippet, offsetX, offsetY }`, offsets 0–1               |
| `viewport`    | no       | `{ w, h, dpr, scrollX, scrollY }`                                               |
| `userAgent`   | no       | ≤ 500 characters                                                                |
| `consoleLogs` | no       | Up to 50 `{ level, message, source?, at? }`, 16 KiB in total                    |
| `metadata`    | no       | Up to 20 keys (`[A-Za-z0-9_.-]`), string, number, boolean or null values, 4 KiB |
| `screenshot`  | no       | `{ uploadId, highlight?, point? }`, from an upload (below)                      |

Returns 201 `{ comment }`.

### Change and delete

| Route                                          | Body / notes                                                                                                                                                    |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PATCH /comments/:commentId`                   | Any of `body`, `status`, `assigneeId` (a user id or `null`). Returns `{ comment }`. One request that changes several fields sends one `comment.updated` webhook |
| `DELETE /comments/:commentId`                  | 204. Deletes the thread, its replies and screenshot                                                                                                             |
| `POST /comments/:commentId/replies`            | `{ body }`. 201 `{ reply, comment }`                                                                                                                            |
| `PATCH /comments/:commentId/replies/:replyId`  | `{ body }`. Returns `{ reply }`                                                                                                                                 |
| `DELETE /comments/:commentId/replies/:replyId` | 204                                                                                                                                                             |

Authors may change their own comments; moderators, project and organization admins, and read-write
API keys may change anyone's on their projects.

```sh
curl -s -X PATCH "https://feedback.example.com/api/v1/comments/$COMMENT" \
  -H "Authorization: Bearer $OVERMARK_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"status":"resolved"}'
```

### Per-person thread state (people only)

`PUT` / `DELETE /comments/:commentId/follow`, `POST /comments/:commentId/read` (`{ upTo? }`),
`GET /inbox?list=mine|following|mentions` (`projectId`, `unread=true`, `cursor`, `limit`) and
`GET /inbox/counts`. API keys get 403.

## Screenshots

| Route                                    | Notes                                                                                                                                                                                                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /projects/:projectId/uploads`      | Raw bytes with `Content-Type: image/webp`, `image/png` or `image/jpeg`; at most 2 MiB and 4096 × 4096. 201 `{ upload: { id, contentType, width, height, size, expiresAt } }`. Claim it within an hour with `screenshot.uploadId` on a new comment |
| `GET /attachments/:attachmentId`         | The image, after checking the caller may see the comment. `Cache-Control: private, no-cache` with an ETag                                                                                                                                         |
| `DELETE /comments/:commentId/screenshot` | Removes the screenshot and keeps the comment. 204                                                                                                                                                                                                 |

When the instance has storage off (`STORAGE_DRIVER=off`) or the project turned screenshots off,
uploads get 403 `screenshots_off`; when storage is failing, 503 `storage_unavailable`.

## Webhooks

Session only (organization owners and admins, project admins, the instance admin). Base:
`/projects/:projectId/webhooks`.

| Route                                               | Notes                                                                                 |
| --------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `GET /`                                             | `{ webhooks }`                                                                        |
| `POST /`                                            | `{ url, description?, events }`. 201 `{ webhook, secret }`. 409 `limit_reached` at 10 |
| `GET /:webhookId`                                   | `{ webhook }`                                                                         |
| `PATCH /:webhookId`                                 | Any of `url`, `description`, `events`, `enabled`                                      |
| `DELETE /:webhookId`                                | 204                                                                                   |
| `POST /:webhookId/secret`                           | Reveals the secret (audited). `{ secret }`                                            |
| `POST /:webhookId/rotate-secret`                    | `{ keepPreviousForHours? }` (0–72, default 24). `{ webhook, secret }`                 |
| `POST /:webhookId/test`                             | Sends `webhook.test` and waits for the result (≤ 11 s). `{ delivery }`                |
| `GET /:webhookId/deliveries`                        | `?status=pending,delivered,failed`, `cursor`, `limit` (≤ 50)                          |
| `GET /:webhookId/deliveries/:deliveryId`            | `{ delivery }` with `payload` and `responseExcerpt`                                   |
| `POST /:webhookId/deliveries/:deliveryId/redeliver` | 201 `{ delivery }`; 409 while it is pending or the endpoint is off                    |

Events, payloads and signatures: [webhooks.md](webhooks.md).

## Everything else

These routes exist for the dashboard and the widget. They work with a session cookie (the widget
routes with guest or widget tokens) and are listed here so you know what is there; their shapes
follow the types in `packages/shared`.

- **Who am I:** `GET /me` (works with an API key: returns the key's organization).
- **Instance:** `GET /instance` (public: version, whether sign-up is open, `setupRequired`),
  `GET`/`PATCH /instance/settings`, `POST /instance/transfer`, `POST /instance/users/lookup`,
  `GET /instance/organizations`, `GET /instance/audit`. Instance admin only, except the first.
- **Organizations:** `GET`/`POST /organizations`; `GET`/`PATCH`/`DELETE /organizations/:orgId`;
  `POST …/transfer`; `GET …/members`, `DELETE …/members/:userId`; `GET`/`POST …/invites`,
  `DELETE …/invites/:inviteId`; `GET`/`POST …/api-keys`, `DELETE …/api-keys/:keyId`;
  `GET`/`PUT …/branding`, `PUT`/`DELETE …/branding/logo`; `GET …/audit`;
  `POST …/projects`; `GET …/email-previews`, `GET …/email-previews/:file`.
- **Projects:** `PATCH`/`DELETE /projects/:projectId`; `GET`/`PUT …/branding` and its logo;
  `GET …/members`, `PATCH`/`DELETE …/members/:userId`; `DELETE …/guests/:guestId`;
  `GET`/`POST …/invites`, `DELETE …/invites/:inviteId`; `GET …/installs` (sites the widget was
  seen on).
- **Invites:** `POST /invites/lookup`, `POST /invites/accept`, `POST /invites/guest`.
- **Your account:** `GET`/`PUT /me/notifications`, `GET /me/sessions`,
  `DELETE /me/sessions/:sessionId`, `DELETE /me/widget-sessions/:id`.
- **Logos for emails:** `GET /logos/:logoId` (public, cached for a year).
- **Widget API:** `/w/:publicKey/…`: `config`, `session`, `guest/email-link`, `comments`,
  `comments/:commentId` (+ `replies`, `follow`, `read`, `screenshot`), `uploads`,
  `attachments/:attachmentId`, `people`, `inbox`, `inbox/counts`. Bearer tokens only, answered
  only for browsers on the project's allowed domains (CORS by `Origin`). API keys get 403.

Outside `/api/v1`:

- `GET /api/health`: `{ status, version, db, migrations, storage }`; 503 when the database or its
  migrations aren't ready. `storage` never changes the status code.
- `/api/auth/*`: sign-up, sign-in, password reset and magic links (Better Auth). JSON only.
- `POST /mcp`: the [MCP server](mcp.md).
- `GET /w.js`, `GET /w/:file`: the [widget](widget.md).
