# Changelog

## 1.1.0 (2026-12-12)

### Added

- **API tab.** Enter where your server serves its OpenAPI document (JSON, OpenAPI 3.0 / 3.1 or Swagger 2.0), press *Load*, and click an endpoint to fill in the request. Path parameters become variables, required query parameters go into the path, optional ones become unchecked rows, and a JSON body is filled in from the example or the schema. Nothing is sent until you press Send, and the document is fetched only when you ask.
- **Variables.** Write `{{name}}` in the path, headers or body. Values live in a *Variables* list opened from the title bar and are filled in just before sending and in *Copy as cURL*. In the response tree, **→ var** next to a value saves it as a variable, so a token from a login response is one click away. Saved requests, history and export files keep the placeholder, not the value.
- **Find in body.** A search box above the response body, with a match count and previous / next. It searches the whole body, not only what is on screen: it reaches text beyond the first 100,000 characters, opens collapsed branches of the tree, and jumps past the 200-children limit. `Ctrl+F` / `⌘F` inside the panel focuses it.
- **Params tab.** The query in the path is shown as key-value rows, next to Headers and Body. Rows and the path stay in sync both ways. Unchecking a row takes it out of the request and keeps it for later. Values are shown as written: nothing is decoded or re-encoded, and editing one row leaves the others untouched.

### Changed

- When the panel is too narrow for the tabs and the buttons to share a line, the cURL / Paste / Save / Send buttons move to a line above the tabs instead of being squeezed.
- **Saved requests hold 200 instead of 30.** When saving does push the oldest one out, the message now names it instead of dropping it silently. Import reports how many were removed.
- The demo server's `POST /login` also returns the token that `/secret` expects, to try variables with. It also serves `/openapi.json` for the API tab, and `/big?n=5000` returns fewer items.

### Compatibility

- Export files keep `version: 1`. Param rows are a new optional field. Older versions ignore it and still send the same URL, because the query stays in the path.

## 1.0.0 (2026-09-17)

### Added

- **Streaming responses.** The body is shown as it arrives, so SSE and other long-lived responses work. Cancel keeps what arrived so far.
- **Form body mode.** The same key-value rows as Fields, sent as `application/x-www-form-urlencoded`. Values stay strings and repeated keys are kept.
- **Paste cURL.** Paste a `curl` command (from docs, an AI, or DevTools) into the Paste dialog or straight into the path field. Understands `-X`, `-H`, `-d` / `--data-*`, `--json`, `-u`, `-G`, `-I`, `-b`, `-A`; drops file bodies and multipart with a warning; rejects anything not on localhost.
- **Send cookies** switch per request, off by default. When on, Chrome's cookies for localhost are attached and `Set-Cookie` responses are stored by Chrome.
- **Auth helper** that writes a Bearer or Basic `Authorization` header.
- **Keyboard shortcut.** `Ctrl+Enter` / `⌘↵` sends from anywhere in the panel.
- **Format** button and an invalid-JSON note under a Raw body that looks like JSON.
- **Download** button that saves the response body exactly as received.
- **Duplicate** button for saved requests.
- Large bodies render in part at first (100,000 characters, 200 tree children per level) with *Show all* / *Show more*, so a 1 MB response no longer freezes the panel.
- Japanese store description and UI strings for the manifest (`_locales/ja`).

### Changed

- The timeout now means 15 seconds *without data*, not 15 seconds in total.
- A truncated body no longer ends in a broken multibyte character.
- Connection failures to an `https` origin mention that Chrome must trust the certificate.
- Toasts now appear at the bottom right and never block clicks on the tabs.

### Compatibility

- Export files keep `version: 1`. New fields are optional, so older versions still import them: the Form mode falls back to Fields and the cookie switch is ignored.
- Requests saved by earlier versions load unchanged.

## 0.7.3 and earlier

Initial releases: requests with headers and a JSON or raw body, history with responses, saved requests with groups, export / import, copy as cURL, a JSON tree view, and the localhost-only guarantee.
