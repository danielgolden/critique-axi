---
name: interactive-ui
description: Open the UI of a running dev server in a browser review surface so the user can annotate elements and selected text, queue feedback, and send it back, using the interactive-ui CLI. Use when the user wants to visually review, annotate, or give feedback on the app you're building together.
license: MIT
metadata:
  author: Kun Chen (kunchenguid)
  argument-hint: <what the artifact should show>
  hermes-tags: html, review, artifacts, visualization
  hermes-category: productivity
---

# interactive-ui

interactive-ui lets the user annotate and give feedback on the UI of the app you're building together, right in the browser, and ships that feedback back to you. Point it at your running dev server with `npx -y interactive-ui <url>` (e.g. `npx -y interactive-ui http://localhost:3000`) so the user can click elements or select text, queue prompts, and send feedback back through `npx -y interactive-ui poll`.

You do not need interactive-ui installed globally - invoke it with `npx -y interactive-ui <url>`.
If interactive-ui output shows a follow-up command starting with `interactive-ui`, run it as `npx -y interactive-ui ...` instead.
In restricted subprocess sandboxes, CI, or agent harnesses where `npx -y` exits opaquely (for example with status 216), use an already-installed copy directly: `node "$(npm root)/interactive-ui/dist/cli.mjs" <url>` for a local install, `node "$(npm root -g)/interactive-ui/dist/cli.mjs" <url>` for a global install, or the bare `interactive-ui <url>` bin after installing once.

## Request

$ARGUMENTS

If the request above is non-empty, the user invoked `/interactive-ui` explicitly - open the dev server URL it names for review, following the workflow below.
If it is empty, infer which dev server URL to review from the conversation.

## When to use

Use interactive-ui when the user wants to visually review, annotate, or give feedback on the UI of an app running on a local dev server, through a browser-based feedback loop

## Workflow

1. Run `npx -y interactive-ui <url>` (e.g. `npx -y interactive-ui http://localhost:3000`) to open or resume a review session in the browser.
2. Run `npx -y interactive-ui poll <url>` to long-poll for the user's annotations and queued prompts.
   On the first poll, prefer `--agent-reply "<one-line summary of what to review first>"` so the conversation panel opens with context.
   The only response that arrives without user action is `artifact_failures`, when the review surface itself is unusable.
   The poll stays silent until the user acts - leave it running, never kill it.
   Keep the poll in the foreground by default and let it return the feedback directly to the agent.
   A background poll is allowed only through a harness-native tracked background-job facility whose completion result is guaranteed to resume or notify the same agent.
   Never use `nohup`, shell `&`, `disown`, redirected fire-and-forget processes, or a detached terminal without an explicit verified callback merely to keep polling alive.
   If the harness has no completion-aware background facility, use the foreground poll or first wire a verified wake callback into the surrounding supervisor.
   Do not tell the user the artifact is being monitored until that wake path is live.
   If the poll gets killed or times out anyway, just re-run it - queued feedback is never lost.
3. If poll returns feedback, edit the app's source - whatever file renders the annotated element - and let your dev server's own hot-reload update the view.
4. Apply the feedback, then poll again with `--agent-reply "<message>"` to reply in the browser and keep the loop going under the same foreground-or-verified-wake-path rule.
5. Run `npx -y interactive-ui end <url>` when the review is finished.
6. `Send & End` ends the session. Its final feedback is still delivered once. After that response, polling stops, and the agent must not reopen the session uninvited. Deliver any remaining updates directly in this conversation.

## Commands & rules

- Run `npx -y interactive-ui <url>` (e.g. `npx -y interactive-ui http://localhost:3000`) to open or resume a review session on a running dev server. If the user explicitly ended the session from the browser, this refuses to reopen it and explains why instead of reopening uninvited - pass `--reopen` only when the user asks for further review or something important needs their visual attention
- Run `npx -y interactive-ui poll <url>` to wait for user feedback. It long-polls and stays silent until the user sends feedback or ends the session, so leave it running - never kill it. The only exception is a fatal artifact_failures response, which means the review surface itself could not be used. Keep the poll in the foreground by default and let it return the feedback directly to the agent. A background poll is allowed only through a harness-native tracked background-job facility whose completion result is guaranteed to resume or notify the same agent. Never use `nohup`, shell `&`, `disown`, redirected fire-and-forget processes, or a detached terminal without an explicit verified callback merely to keep polling alive. If the harness has no completion-aware background facility, use the foreground poll or first wire a verified wake callback into the surrounding supervisor. Do not tell the user the artifact is being monitored until that wake path is live. If the poll gets killed or times out anyway, just re-run it - queued feedback is never lost. `Send & End` ends the session. Its final feedback is still delivered once. After that response, polling stops, and the agent must not reopen the session uninvited.
- Run `npx -y interactive-ui end <url>` to end a session as the agent - ending it this way still allows a plain reopen later. When the user ends it from the browser instead, a later `npx -y interactive-ui <url>` refuses to reopen it without `--reopen`
- Run `npx -y interactive-ui stop` to shut down the background server (it also self-stops when idle or after the last session ends with nothing connected)
- Use interactive-ui when the user wants to visually review, annotate, or give feedback on the UI of an app running on a local dev server, through a browser-based feedback loop
