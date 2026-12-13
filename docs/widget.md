# Embedding the widget

The widget is the toolbar people use to leave comments on your site. You add one script tag;
everything else is set per project in the dashboard.

The widget's code (`packages/widget`, and `packages/shared`, which it bundles) is MIT-licensed, so adding it to a client's site puts no
copyleft obligations on that site.

## The script tag

Each project has a public key (`pk_…`). Copy the tag from the project's **Install** tab, or write
it yourself:

```html
<script src="https://feedback.example.com/w.js" data-project="pk_…" async></script>
```

`https://feedback.example.com` is your Overmark instance (its `PUBLIC_URL`). The page has to be on
one of the project's allowed domains (see [Allowed domains](#allowed-domains)); anywhere else the
widget shows a "not switched on" card and logs one console warning.

Until a visitor opens the widget, the only file fetched is `w.js` (under 2 kB). Opening it loads
`/w/app.<hash>.js` from the same server. Taking or showing a screenshot loads one more file,
`/w/capture.<hash>.mjs`.

### Attributes

| Attribute       | Values                                                                                                              | Default                  |
| --------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| `data-project`  | The project's public key. Required.                                                                                 |                          |
| `data-hotkey`   | `Ctrl`, `Alt`, `Shift`, `Meta` (one to three) plus a letter or digit, e.g. `Ctrl+Shift+K`; or `off`                 | `Alt+Shift+O`            |
| `data-theme`    | `light` or `dark`                                                                                                   | The visitor's preference |
| `data-position` | Where the toolbar docks (see below)                                                                                 | `bottom-right`           |
| `data-button`   | Present or absent. Loads the widget in the background so it can show the floating button, if the project has it on. | Absent                   |
| `nonce`         | Your CSP nonce; copied to the widget's own script tag                                                               |                          |

An invalid `data-hotkey` falls back to the default; an unknown `data-theme` or `data-position` is
ignored.

The project's trigger settings in the dashboard win over the tag once a visitor's browser has
loaded them. If you turn the hotkey off or change it there, visitors pick up the change without a
new snippet (the loader caches the settings for up to 7 days).

`data-position` takes a side and an alignment along it: `bottom-right`, `bottom-center`,
`bottom-left`, `top-left`, `top-center`, `top-right`, `left-top`, `left-center`, `left-bottom`,
`right-top`, `right-center`, `right-bottom`. On the left and right the toolbar is vertical. On
phones a left or right position is shown at the bottom. Visitors can move the toolbar themselves
(drag it, or "Move toolbar" in its menu); their choice is remembered in their browser for that
site and wins over the attribute.

## Ways to open it

Which of these work is set per project under **Settings → How the widget opens**:

- **Hotkey.** `Alt+Shift+O` unless you changed it.
- **Invite link.** A link from the project's People tab (`…#overmark-invite=omi_…`) opens the
  widget and signs the guest in. The token is removed from the address bar at once.
- **Stored session.** Someone who signed in before gets the toolbar back on their next visit.
- **An element on your page.** Any element with `data-overmark-open`, or a link to `#overmark`:

  ```html
  <button type="button" data-overmark-open>Send feedback</button>
  <a href="#overmark" data-overmark-mode="bug">Report a bug</a>
  ```

  `data-overmark-mode` (lower-case letters, digits, `-` and `_`, up to 40 characters) is stored as
  `metadata.mode` on comments made in that session, so you can tell a bug report from general
  feedback in the dashboard, the API and webhooks. Elements added to the page later work too.

- **Floating button.** An always-visible launcher. Off by default; needs `data-button` on the tag.
- **JavaScript.** `window.Overmark.open()` and `window.Overmark.close()`:

  ```js
  document.querySelector("#help-menu-feedback").addEventListener("click", () => {
    window.Overmark?.open({ mode: "feedback" });
  });
  ```

  Calls made before the widget has loaded are queued. `close()` hides the toolbar and pins for
  the rest of the tab's session.

A link to a single thread (`…#overmark-thread=<id>`, as the dashboard's "Open on site" makes)
opens the widget on that thread.

## Who can comment

Also per project, under **Settings → Who can comment**:

- **Invited only** (default). People join through an invite link or email, or sign in with an
  Overmark account. Anyone else who opens the widget is asked for an invite.
- **Anyone.** Each visitor gives a name (an email is optional) and can comment. Writes are rate
  limited per visitor and per project.

People with an Overmark account sign in through a small window on your instance
(`/widget/connect`); the password is only ever typed there. The site gets a token that works only
for that project's widget, only from that site and for at most 14 days. Signing out of Overmark
ends it.

## Allowed domains

A project's allowed domains decide where the widget runs, which sites guests may join from and on
which pages comments may be left.

| Entry                             | Allows                                                 |
| --------------------------------- | ------------------------------------------------------ |
| `shop.example.com`                | `https://shop.example.com` (port 443)                  |
| `*.example.com`                   | https on any subdomain of `example.com`                |
| `shop.example.com:8443`           | https on that port                                     |
| `localhost`, `127.0.0.1`, `[::1]` | http and https, on any port unless the entry names one |
| `http://staging.example.com:8080` | exactly that origin                                    |

Any other plain-http site has to be listed with its scheme (and its port, if not 80).

The Install tab lists the sites the widget was last seen on, so you can check the tag is live.

## Content-Security-Policy

If your site sends a CSP, allow the instance's origin for scripts and requests:

```
script-src  https://feedback.example.com     # or a nonce on the tag plus 'strict-dynamic'
connect-src https://feedback.example.com
```

That is all the widget needs to work. It needs no `style-src`, `font-src` or `frame-src` entry, and
no `'unsafe-inline'` or `'unsafe-eval'`.

**Screenshots need `img-src data:`.** The widget draws the screenshot in the browser through a
`data:` image. If your `img-src` (or `default-src`) doesn't include `data:`, comments are still
sent, just without a screenshot, and the browser reports one CSP violation. After that the widget
skips screenshots in that browser for a week, so you get at most one report per visitor per week.
To allow screenshots:

```
img-src 'self' data:      # plus whatever images the site already allows
```

**Trusted Types.** A site that enforces `require-trusted-types-for 'script'` adds
`trusted-types overmark`; the widget's one script URL goes through a policy of that name.

**Other headers.** `Cross-Origin-Embedder-Policy: require-corp` works as it is: the widget's files
carry `Cross-Origin-Resource-Policy: cross-origin`. `Cross-Origin-Opener-Policy: same-origin` cuts
the sign-in window off from the page, so account sign-in does not work there (invite links and
guests still do); `same-origin-allow-popups` is fine.

A complete policy for a site that wants screenshots:

```
Content-Security-Policy: default-src 'self'; script-src 'self' https://feedback.example.com; connect-src 'self' https://feedback.example.com; img-src 'self' data:; require-trusted-types-for 'script'; trusted-types overmark
```

## Keeping things out of screenshots

The reporter sees the screenshot before sending and can remove it. On top of that:

- Password, card-number and one-time-code fields are always hidden.
- The values of all other form fields are hidden too, unless you turn off **Hide form fields in
  screenshots** in the project's settings.
- Anything else you don't want captured gets `data-overmark-mask`. The element and everything
  inside it is drawn as a striped box of the same size:

  ```html
  <section class="account-summary" data-overmark-mask>
    <p>IBAN DE89 3704 0044 0532 0130 00</p>
  </section>
  ```

Cross-origin frames, and images the browser doesn't let the page read, are drawn as grey boxes.
Screenshots can be turned off for a whole project under **Settings → What the widget captures**.

## What a comment captures

With each comment the widget sends: the page URL and title, the pinned element (CSS selector,
XPath, a text snippet and the click position inside the element), the viewport size, device pixel
ratio and scroll position, the user agent, recent console errors and warnings (up to 50, unless
the project turned **Console errors** off), the screenshot, and `metadata.mode` when one was set.
Agents get all of this through the [API](api.md) and [MCP](mcp.md).

## Single-page apps

The widget notices route changes on its own (Navigation API, `popstate`, `hashchange`) and loads
the pins of the new page. It never patches `history.pushState`. If your framework replaces
`<body>`, the widget stays: it lives under `<html>`.

## Caching

`w.js` is cached for 5 minutes (with an ETag), the hashed bundle for a year. After an upgrade a
page with an old loader fetches the new bundle by itself. Overmark compresses both files itself
(Brotli or gzip).
