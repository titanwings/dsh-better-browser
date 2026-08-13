# dsh-better-browser

> A DeepSeek Harness (DSH) host plugin that lets the model drive your **REAL
> browser** through Kimi WebBridge — navigate, snapshot, click, fill,
> evaluate, screenshot, inspect network, and manage tabs.

[English](README.en.md) | [中文](README.md)

## What is this

`dsh-better-browser` is a host plugin for [DeepSeek Harness](https://github.com/deepseek-ai)
(DSH). It bridges Kimi WebBridge's local daemon into thirteen `webbridge_*` model
tools, so the model can operate **the user's own browser** — logins, cookies,
and already-open tabs included — instead of a headless one. Browser state stays
in the user's browser and never enters the model request.

It ships **no browser-driving code of its own**: the real work is done by the
Kimi WebBridge daemon and browser extension. This plugin only translates that
capability into model-facing tools on the DSH side.

## How it works

```
model ── webbridge_* tools ──▶ dsh-better-browser plugin
                                   │ POST /command
                                   ▼
                         kimi-webbridge daemon (127.0.0.1:10086)
                                   │
                                   ▼
                         WebBridge browser extension
                                   │
                                   ▼
                         user's REAL browser (with logins)
```

Every tool call is one HTTP round-trip to the local daemon. The returned
payload is folded into a compact one-line `summary` plus the raw `detail`.

## Features

- **Real browser, not headless**: logins, cookies, and live sessions preserved
- **Thirteen model tools**: navigate / find_tab / snapshot / click / fill /
  evaluate / screenshot / list_tabs / network / upload / save_as_pdf /
  close_tab / close_session
- **One task = one tab group**: a `session` name groups tabs, keeping tasks
  cleanly isolated
- **Local-first**: the daemon runs on your machine; browser state never leaves it
- **No KV-cache burden**: browser state lives outside the model request

## Prerequisites (required!)

This plugin is an adapter — **without the pieces below, browser control does
not work**. You must install Kimi WebBridge separately (an independent product
by Moonshot AI; this plugin contains none of its code). Full install and
browser-extension setup instructions live on Kimi's official pages:
[feature page](https://www.kimi.com/features/webbridge) /
[help center](https://www.kimi.com/help/kimi-webbridge/kimi-webbridge-introduction).
In short:

```bash
# 1. Install the daemon:
curl -fsSL https://cdn.kimi.com/webbridge/install.sh | bash

# 2. Install the Kimi WebBridge browser extension and let it connect to the
#    daemon (search "Kimi WebBridge" in the Chrome Web Store), then check:
kimi-webbridge status   # expect "extension_connected": true
```

If the daemon is not running, tools fail loud with a `daemon_unreachable`
error that tells you to run `~/.kimi-webbridge/bin/kimi-webbridge start`.

## Install

```bash
# Add to the official web profile (pin to a tag/commit for stability):
dsh plugin --profile web add github:dsh-external/dsh-better-browser#v0.3.0
```

This package declares `dsh.bundle`, so `dsh plugin add` appends it as a
profile bundle layer and registers the plugin automatically — no hand-written
patch needed. Restart `dsh web` afterwards (production mode has no hot reload
— a restart is required), refresh the page, and the `webbridge_*` tools
become available to the model.

### Relationship to the WebBridge protocol

This repository is distributed as `@dsh-external/dsh-better-browser` and keeps
the stable `webbridge` composition row and `webbridge_*` tool protocol. The
current DSH Web profile does not bundle WebBridge; this package adds that row.
Cordis Loader row ids must be unique and `insert` does not replace an existing
row: if another bundle already mounts `webbridge`, remove or disable one of
the two before booting the profile, or startup fails with a duplicate-row
error.

### Upgrading from the old name

GitHub redirects the old repository URL, but the package identity in
`package.json` and the DSH profile dependency name changed with the product.
Profiles that already contain
`@dsh-external/dsh-kimi-browser` must remove the old package before adding the
new one, so both bundles are not retained at once:

```bash
dsh plugin --profile web remove @dsh-external/dsh-kimi-browser
dsh plugin --profile web add github:dsh-external/dsh-better-browser#v0.3.0
```

The `webbridge` row id, all `webbridge_*` tool names, and the existing config
fields are unchanged; tool calls and config overlays require no migration.

## Model experience

### Tools

| Tool | Purpose |
|------|---------|
| `webbridge_navigate` | Open a URL (new tab or current), set the tab group label |
| `webbridge_find_tab` | Re-select a tab this task opened, or borrow the user's active tab |
| `webbridge_snapshot` | Read the page's accessibility tree (text + `@e` refs) |
| `webbridge_click` | Click an element by `@e` ref or CSS selector |
| `webbridge_fill` | Type into inputs / textareas / contenteditable editors |
| `webbridge_evaluate` | Run JS in the page (async supported) |
| `webbridge_screenshot` | Capture the page or one element to a file path |
| `webbridge_list_tabs` | List the tabs opened in the session |
| `webbridge_network` | Inspect network activity (start/stop/list/detail) |
| `webbridge_upload` | Upload local files through a file input (selector + paths) |
| `webbridge_save_as_pdf` | Render the current page to a PDF (saved under /tmp/kimi-webbridge-pdfs/) |
| `webbridge_close_tab` | Close the current tab of the session |
| `webbridge_close_session` | Close ALL tabs of the session (clears the tab group) |

### Session and closing rules (model contract)

These rules come from the upstream Kimi WebBridge skill and are part of the
model contract:

- **One task = one session = one tab group.** Pick a `session` name at the
  task's start and keep it on EVERY call — never switch mid-task.
- **Name it after the task**, not the site (`camping-research`, not
  `kimi.com`).
- **`group_title`** is the human-readable group label, set on the FIRST
  `navigate` of the task, written in the user's language.
- **Browser actions never run in parallel.** Every `webbridge_*` tool
  declares exclusive scheduling (`isConcurrencySafe=false`): tabs of one
  session are shared mutable state, so even a read must not interleave with
  an in-flight action — the model sequences calls in order.
- **Configurable timeout budget.** Every tool carries `timeoutMs` (default
  30000), enforced by `dsh-timeout-policy` when present in the composition;
  the daemon round-trip has the same upper bound of its own.
- **Closing is always user-initiated.** Call `webbridge_close_session` ONLY
  when the user explicitly asks to close/clear the tabs; never close tabs
  automatically at the end of a task.

## Configuration

The plugin reads its configuration from the `webbridge` row of the
profile's `cordis.yml` (or a `--config` overlay):

| Field | Default | Meaning |
|-------|---------|---------|
| `baseUrl` | `http://127.0.0.1:10086` | Daemon base URL (http/https). |
| `timeoutMs` | `30000` | Per-call timeout budget in ms (positive integer). |

```yaml
# $DSH_HOME/profiles/web/cordis.patch.yml (or a --config overlay)
- id: webbridge
  config:
    baseUrl: http://127.0.0.1:10086
    timeoutMs: 30000
```

Invalid values (a non-http(s) `baseUrl`, a non-positive `timeoutMs`) fail
loud at plugin mount time — no silent fallback.

## Known limitations

- **`event.isTrusted`** — sites that strictly check trusted input (some banking
  portals, captchas) ignore synthetic `click`/`fill`; the daemon's `cdp`
  escape hatch is not exposed as a tool yet
- **Cross-origin iframes** — snapshot/click/fill/evaluate operate on the top
  frame only
- **Screenshots** — the daemon writes to a temp path and returns the path; the
  model must use a Read tool to view the image
- **Daemon lifecycle** — tab groups are maintained by the daemon; restarting
  the daemon clears them

## Development

The DSH official packages (`@deepseek-ai/dsh-*`, `cordis`, `schemastery`) are
not on the public npm registry; the dev toolchain resolves them from a DSH
source checkout:

```bash
pnpm link:dsh -- /path/to/dsh    # record the checkout (.dsh/source/current)
pnpm typecheck                   # tsc: this plugin's code, fully strict against DSH's built type surface
pnpm test                        # vitest: mock-daemon unit + plugin + Loader smoke suites
pnpm build                       # tsc → lib/types, tsdown → lib/index.js
pnpm check                       # typecheck + test + build in one run
```

`lib/` is committed, so git installs consume the built artifacts directly —
no build needed. Test matrix:

- `tests/client.spec.ts` — daemon client: success, rejection, HTTP errors,
  non-JSON bodies, timeouts, config validation (mock HTTP daemon; no real
  Kimi install required)
- `tests/tools.spec.ts` — all thirteen model tools: argument forwarding,
  required-field validation, output folding, presentation
- `tests/plugin.spec.ts` — mounting on a real Cordis context, HMR-safe
  disposal, config wiring, loud misconfiguration
- `tests/loader.spec.ts` — **real entry path smoke**: the built bundle boots
  through the actual Loader from a cordis.yml and serves one browser action
  (run after `pnpm build`)
- Set `KIMI_WEBBRIDGE_IT=1` to run the integration test against a live
  daemon (requires an installed Kimi WebBridge)

## Acknowledgements & trademarks

This plugin's protocol layer is compatible with
[Kimi WebBridge](https://www.kimi.com/). Kimi WebBridge is a product and
trademark of Moonshot AI; its daemon, browser extension, and their code belong
to Moonshot AI and must be installed and used under Kimi's own terms. This
plugin is an HTTP-protocol adapter only and contains none of that code.

## License

BSD-3-Clause. See [LICENSE](LICENSE).
