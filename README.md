<h1 align="center">critique-axi</h1>
<p align="center">
  <a href="https://www.npmjs.com/package/critique-axi"
    ><img alt="npm" src="https://img.shields.io/npm/v/critique-axi?style=flat-square"
  /></a>
  <a href="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-blue?style=flat-square"
    ><img alt="Platform" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-blue?style=flat-square"
  /></a>
</p>

<h3 align="center">Annotate the app you're building, not a description of it.</h3>

Agents are good at writing code, but the human-agent feedback loop on a running app is lacking and falls back into screenshots and long responses for "tell me what to change."
That loses the thing a real UI is best at: interacting with it directly.

critique-axi points a browser at your running dev server through a local reverse proxy, lets you click elements or select text to annotate them, and ships that feedback back to the agent so it can find and edit the right source.

- **Your app, unmodified** - critique-axi reverse-proxies your dev server; nothing is installed in your app and it renders exactly as it does on its own port, hot reload included.
- **Local-first** - Everything runs through a local CLI and local server, with no cloud dependency in the feedback loop.
- **Human-AI collaboration** - Click an element or select text, type feedback, queue it, and send it to the agent without leaving the browser.
- **Source-aware** - When the app is a React dev build, annotations carry a best-effort component name and file:line alongside the element selector, so the agent doesn't have to guess where to look.

critique-axi is an [AXI](https://axi.md), which means -

- It's just a CLI any capable agent can run without setup.
- It's optimized for agent ergonomics. TOON output, long polling, and contextual disclosure making it highly token efficient.
- The skill and hooks below only handle discovery; agents learn to use the AXI by using it.

## Quick Start

Install the skill in the [Agent Skills](https://agentskills.io) format with [`npx skills`](https://github.com/vercel-labs/skills):

```sh
npx skills add danielgolden/critique-axi --skill critique
```

That is the entire setup - no npm install needed.
The skill teaches your agent to run critique-axi through `npx -y github:danielgolden/critique-axi`, so the CLI comes along on demand.
In restricted subprocess sandboxes, CI, or agent harnesses where `npx -y` exits opaquely, the skill also documents direct installed-copy fallbacks through the local or global npm install path.
Its frontmatter also includes Hermes Agent metadata, so Hermes-compatible harnesses can categorize and surface it as a first-class productivity skill.

Then, in agents that expose skills as slash commands (Claude Code, for example), invoke it directly:

```
/critique let's review the signup form together
```

Or just ask the agent to pull up what you're building so you can look at it and give feedback - the agent loads the skill on its own when it recognizes the task.

By default the skill lands in the current project's skills directory (`.claude/skills/`, for example); add `-g` to install it for all projects (`~/.claude/skills/`).

## Other Ways to Use critique-axi

The skill is the recommended path, but it is not the only one.

### Zero setup

critique-axi is an AXI, so any capable agent can run the CLI directly with nothing installed at all.
Just tell your agent:

```
My dev server is running at http://localhost:3000 - use `npx -y github:danielgolden/critique-axi` to open it so I can give you feedback.
```

### Session hook

Want critique-axi's ambient context - including your live open sessions - fed into every agent session instead of loading on demand?
Install the CLI globally and opt into the hook:

```sh
npm install -g github:danielgolden/critique-axi
critique-axi setup hooks
```

This installs a `SessionStart` hook for **Claude Code**, **Codex**, **OpenCode**, and **GitHub Copilot CLI** that surfaces open sessions and usage guidance at the start of each session.
Unlike the skill, the hook also shows your live open sessions, so a fresh agent session can resume an in-flight review.
**Restart your agent session after running this** so the new hook takes effect.

### Agent Plugin

critique-axi also ships as an [Agent Plugin](https://agent-plugins.org) - the vendor-neutral packaging standard for skills and MCP servers - so clients that speak that format can load it directly.

**No marketplace is involved.** The installed npm package _is_ the plugin: `plugin.json` sits at the package root next to the `skills/` directory, so whatever `npm install` already put on disk is a complete, conformant plugin. Install the CLI, then register it:

```sh
npm install -g github:danielgolden/critique-axi
critique-axi setup plugin
```

That registers the installed package with every supported client it finds - **VS Code**, **Cursor**, and **GitHub Copilot CLI** - and reports which ones were absent. It is opt-in and idempotent, and it repairs the registered path after a reinstall or relocation. Reload each client afterward.

Each client is registered independently: one that cannot be registered is reported with what to do about it, and never blocks the others or fails the command.

To register by hand instead, point any client at the package directory (`npm root -g`/`critique-axi`):

| Client             | Register with                                                                                                         |
| ------------------ | --------------------------------------------------------------------------------------------------------------------- |
| VS Code            | `"chat.pluginLocations": { "<package-dir>": true }` in user settings                                                  |
| Cursor             | link the package dir at `~/.cursor/plugins/local/critique-axi` (`setup plugin` handles Windows link compatibility)    |
| GitHub Copilot CLI | `copilot plugin install <package-dir>` (or `copilot plugin install danielgolden/critique-axi` straight from the repo) |

Codex and ChatGPT install plugins only from marketplace sources, so Codex users should use the session hook above instead.
critique-axi declares no MCP server - the CLI itself is the agent interface - so a plugin install brings the same `critique-axi` skill, and the skill and plugin are alternatives rather than a stack.

### From source

```sh
git clone https://github.com/danielgolden/critique-axi.git
cd critique-axi
pnpm install --frozen-lockfile
pnpm run build
pnpm link
```

## How It Works

```
┌─────────────────────────┐
│ Your dev server runs    │
│ at http://localhost:xxxx│
└───────────┬──────────────┘
            ▼
┌────────────────────────┐
│ critique-axi <url>   │
│ opens a local review   │
│ browser tab            │
└───────────┬─────────────┘
            ▼
┌────────────────────────┐
│ A dedicated local proxy│
│ serves your app        │
│ untouched, with one    │
│ small SDK script added │
└───────────┬─────────────┘
            ▼
┌────────────────────────┐
│ You click elements or  │
│ select text, queue     │
│ feedback, and send it  │
└───────────┬─────────────┘
            ▼
┌────────────────────────┐
│ critique-axi poll    │
│ waits and returns the  │
│ prompts you queued     │
└─────────────────────────┘
```

- **Origin identity** - Sessions are keyed by your dev server's origin, so agents do not need opaque IDs; `critique-axi http://localhost:3000` and `critique-axi http://localhost:3000/settings` resolve to the same session.
- **Reverse proxy, not a copy** - Each session gets its own dedicated local proxy on an ephemeral port, reverse-proxying your dev server root-path-faithfully - absolute paths like `/@vite/client` or `/_next/*` work exactly as they do outside critique-axi, because nothing is rewritten except one injected script tag on HTML responses. WebSocket upgrades (Vite/Next hot-module-reload) pass straight through.
- **Your app's own origin** - The review iframe's sandbox grants your app its own origin (storage, cookies, IndexedDB all work normally), which is safe specifically because that origin is the dedicated proxy port, never the review chrome's own origin.
- **Hot reload, not file watching** - critique-axi doesn't watch or reload anything itself; your dev server's own hot-module-reload is what makes edits show up. There is no live-reload configuration to think about.
- **Source hints** - When your app runs React in a dev build, annotations include a best-effort `source` field - component name and, when available, file:line - resolved from React's own fiber tree at click time. It degrades cleanly to selector-only on any other framework, in production builds, or when detection simply fails.
- **Feedback controls** - Native controls (radios, checkboxes, inputs, selects, buttons, labels, disclosure summaries, contenteditable) are interactive automatically in explore mode, so they do not need any markup changes; annotate mode is where clicks are captured for feedback instead.
  Queued annotation preview pills and chat history share a scrollable Conversation panel above a sticky composer, so long feedback queues do not push the text box or send controls off screen.
  The browser chrome keeps editing actions in the overflow menu (copy URL, reload, copy DOM snapshot, end session), while the composer exposes **Send & End** beside **Send to Agent** to submit queued prompts and user-ended attribution together.
- **Keyboard shortcuts** - In the chrome composer, Enter sends queued prompts and Shift+Enter inserts a newline.
  In the annotation card, Enter queues the annotation, Shift+Enter inserts a newline, and Ctrl+Enter (Cmd+Enter on macOS) queues it and sends all queued prompts immediately.
  Cmd+I or Ctrl+I toggles between annotate and explore mode from either the browser chrome or the app iframe, including while focus is in a textarea or control.
- **Agent presence** - The browser shows when no agent is listening, keeps queued feedback for the next successful `critique-axi poll` send even across reloads, and only blocks human sends while the agent is working on delivered feedback; the agent's reply (`--agent-reply`) concludes that work and re-enables sends.
  The no-timeout poll always writes an immediate stderr banner so it is visibly not hung; it adds the periodic stderr wait ticks only in an interactive terminal, so when stderr is piped (as under agent harnesses) the captured output carries no tick noise. Stdout always stays reserved for the final response; if the poll is interrupted or times out, re-run it because queued feedback is never lost.
  Codex-specific guidance keeps that poll attached to the active turn instead of hiding it in a background task, because completed background tasks may not resume the agent.
- **Session end etiquette** - critique-axi tracks who ended a session: a human clicking **End session** (or **Send & end session**) in the browser is a user-initiated end, while `critique-axi end <url>` is agent-initiated.
  A plain `critique-axi <url>` after a user-initiated end refuses to reopen the browser and returns guidance instead; pass `--reopen` only when the user asks for further review or something important needs their visual attention.
  Agent-initiated ends keep reopening normally, same as before.
  `critique-axi poll`'s `ended` response and the `feedback` response for the final batch before an end both carry `next_step` guidance telling the agent to stop polling and deliver remaining updates in chat instead of reopening.
- **Precise targets** - Text annotations include selected text plus range anchors, so agents are not limited to whole-element selectors.
- **Image attachments** - Attach reference images (PNG, JPEG, WebP) to an annotation by pasting, drag-dropping, or using the annotation card's **Attach image** picker; each shows a thumbnail chip with upload, remove, retry, and error states.
  Images are stored under the state dir and the queued prompt carries a server-generated absolute `path` and content-hash `id` (plus mime and dimensions) - never the raw bytes - so `critique-axi poll` hands the agent a local file path to open.
  Limits are `CRITIQUE_AXI_MAX_ATTACHMENT_BYTES` (default 10 MiB per image), `CRITIQUE_AXI_MAX_ATTACHMENTS_PER_PROMPT` (default 4), and `CRITIQUE_AXI_MAX_PROMPT_ATTACHMENT_BYTES` (default 25 MiB per annotation); if any image is missing or any annotation breaches a count or byte cap, the entire send batch is rejected, the queue is preserved, and the reason is surfaced in the composer rather than silently dropping images.
  As a browser-side abuse guard, each chrome page allows 30 upload attempts per rolling minute, 4 uploads in flight at once, and 256 MiB of attempted image bytes over its lifetime; rejected uploads stay visible on their annotation card for retry or removal.
  Attachments are cleaned up by `CRITIQUE_AXI_ATTACHMENT_TTL_MS` (default 7 days; `0`/`off` disables) but only once no pending prompt still references them; `CRITIQUE_AXI_MAX_ATTACHMENT_DISK_MB` (default 512 MiB; `0`/`off` disables) caps total attachment disk.
  The cap is enforced when an image is uploaded, not just periodically: the upload first reclaims unreferenced files (oldest first, and never one added within the last hour), and if it still would not fit, that upload is refused with a storage-full error on its chip instead of discarding an image an annotation is about to send.
- **Dev-server reachability** - If your dev server stops responding, the browser shows a small retrying page and the agent's poll receives a fatal `dev-server-unreachable` failure identifying the origin - a slow-but-alive server (a cold Next.js compile, for example) is never treated as unreachable, only a genuine connection refusal or server error.
- **Server cleanup** - The detached server stops after the last session ends when nothing is connected, or after `CRITIQUE_AXI_IDLE_TIMEOUT_MS` (default 30 minutes) with no browser or poll connections.
  Set `CRITIQUE_AXI_IDLE_TIMEOUT_MS=0` or `off` to disable idle self-shutdown.
- **Local-first state** - Session state stays under `~/.critique-axi/` by default, or `CRITIQUE_AXI_STATE_DIR` when set.
- **Server port** - Set `CRITIQUE_AXI_PORT` to choose the server port; it defaults to `4388`.
- **Network binding** - The server binds to loopback (`127.0.0.1`) by default. Set `CRITIQUE_AXI_HOST` to bind elsewhere; a wildcard (`0.0.0.0` or `::`) binds every interface. Binding beyond loopback exposes an unauthenticated server that can proxy and read local state to anything that can reach it, so only do so on a trusted network. Set `CRITIQUE_AXI_LINK_HOST` to control the hostname written into generated session links (defaults to the bind address, or loopback when bound to a wildcard).
- **Allowed hosts** - To defend against DNS rebinding, the server rejects (`403`) any request whose `Host` header is missing or not one it answers to: the loopback names (`127.0.0.1`, `::1`, `localhost`) plus the configured bind and link host. If you reach the server under another name - a wildcard bind accessed by LAN IP, a reverse-proxy hostname, or an extra interface - list those names in `CRITIQUE_AXI_ALLOWED_HOSTS` (whitespace-separated) to allow them. Behind a reverse proxy, the forwarded `X-Forwarded-Host` is validated against the same list, so add your public hostname there and have the proxy send it together with `X-Forwarded-Proto`. Set `CRITIQUE_AXI_ALLOWED_HOSTS` to `*` to disable the check entirely (only when the server sits behind your own authentication or proxy).
- **Browser opening** - Set `CRITIQUE_AXI_NO_OPEN=1`, equivalent to `--no-open`, to create or resume a session without launching a browser window.

## CLI Reference

| Command                     | Description                                                                                                                                                                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `critique-axi`              | Show current sessions and usage guidance.                                                                                                                                                                                                         |
| `critique-axi update`       | Check for or apply the latest npm release through the AXI SDK self-updater.                                                                                                                                                                       |
| `critique-axi <url>`        | Open or resume a review session on a running dev server. Refuses to reopen a session the user explicitly ended from the browser unless `--reopen` is passed.                                                                                      |
| `critique-axi poll <url>`   | Long-poll until the user sends feedback or ends the session. Leave no-timeout polls running, or re-run them if interrupted. Codex guidance keeps polls attached to the active turn. On `status: ended`, stop polling and do not reopen uninvited. |
| `critique-axi end <url>`    | End a session as the agent; unlike a user-initiated end from the browser, this still allows a plain reopen later.                                                                                                                                 |
| `critique-axi stop`         | Shut down the background server.                                                                                                                                                                                                                  |
| `critique-axi setup hooks`  | Install or repair optional SessionStart hooks for Claude Code, Codex, OpenCode, and GitHub Copilot CLI; restart the agent session afterward.                                                                                                      |
| `critique-axi setup plugin` | Register the installed package as an [Agent Plugin](https://agent-plugins.org) in VS Code, Cursor, and GitHub Copilot CLI; opt-in, idempotent, no marketplace involved. Reload each client afterward.                                             |
| `critique-axi server`       | Run the local critique-axi server.                                                                                                                                                                                                                |

> **Note:** `critique-axi update` checks npm for a published release. Until `critique-axi` is published to npm, it will report no update available; reinstall from GitHub to get the latest instead.

### Flags

| Command               | Flag                  | Description                                                                                                                                                                                                                             |
| --------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `critique-axi <url>`  | `--no-open`           | Ensure the server/session exists without opening another browser window.                                                                                                                                                                |
| `critique-axi <url>`  | `--reopen`            | Reopen a session the user explicitly ended from the browser; without it, a plain open refuses and explains why instead of reopening uninvited.                                                                                          |
| `critique-axi update` | `--check`             | Report current vs latest npm version without installing an update.                                                                                                                                                                      |
| `critique-axi poll`   | `--agent-reply "..."` | Show the agent's reply in the existing browser chat and re-enable human sends before polling again.                                                                                                                                     |
| `critique-axi poll`   | `--timeout-ms <ms>`   | Test/debug escape hatch only; agents should normally omit it and leave the long poll running.                                                                                                                                           |
| `critique-axi stop`   | `--port <port>`       | Shut down a server running on a non-default port.                                                                                                                                                                                       |
| `critique-axi server` | `--verbose`           | Log session and proxy events to stderr; can also be enabled with `CRITIQUE_AXI_DEBUG=1`. Detached server output is appended to `~/.critique-axi/server.log` (or `CRITIQUE_AXI_STATE_DIR/server.log`) for startup and crash diagnostics. |

## Development

```sh
pnpm run check          # Run all verification commands
pnpm run build          # Bundle the publishable CLI and chrome assets
pnpm run build:skill    # Regenerate the installable critique-axi skill
pnpm test               # Run node:test tests
pnpm run lint           # Run ESLint
pnpm run format:check   # Check Prettier formatting
pnpm run typecheck      # Run TypeScript checkJs validation
```
