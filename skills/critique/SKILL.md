---
name: critique
description: Open the UI of a running dev server in a browser review surface so the user can annotate elements and selected text, queue feedback, and send it back, using the critique-axi CLI. Use when the user wants to visually review, annotate, or give feedback on the app you're building together.
license: MIT
metadata:
  author: Daniel Golden (danielgolden)
  argument-hint: <the running dev server URL>
  hermes-tags: ui, review, feedback, dev-server
  hermes-category: productivity
---

# critique-axi

critique-axi lets the user annotate and give feedback on the UI of the app you're building together, right in the browser, and ships that feedback back to you. Point it at your running dev server with `npx -y github:danielgolden/critique-axi <url>` (e.g. `npx -y github:danielgolden/critique-axi http://localhost:3000`) so the user can click elements or select text, queue prompts, and send feedback back through `npx -y github:danielgolden/critique-axi poll`.

You do not need critique-axi installed globally - invoke it with `npx -y github:danielgolden/critique-axi <url>`.
If critique-axi output shows a follow-up command starting with `critique-axi`, run it as `npx -y github:danielgolden/critique-axi ...` instead.
In restricted subprocess sandboxes, CI, or agent harnesses where `npx -y` exits opaquely (for example with status 216), install once from GitHub (`npm install github:danielgolden/critique-axi`) and use the installed copy directly: `node "$(npm root)/critique-axi/dist/cli.mjs" <url>` for a local install, `node "$(npm root -g)/critique-axi/dist/cli.mjs" <url>` for a global install, or the bare `critique-axi <url>` bin after installing once.

## Request

$ARGUMENTS

If the request above is non-empty, the user invoked `/critique` explicitly - open the dev server URL it names for review, following the workflow below.
If it is empty, infer which dev server URL to review from the conversation.

## When to use

Use critique-axi when the user wants to visually review, annotate, or give feedback on the UI of an app running on a local dev server, through a browser-based feedback loop

## Workflow

1. Run `npx -y github:danielgolden/critique-axi <url>` (e.g. `npx -y github:danielgolden/critique-axi http://localhost:3000`) to open or resume a review session in the browser.
2. Run `npx -y github:danielgolden/critique-axi poll <url>` to long-poll for the user's annotations and queued prompts.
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
5. Run `npx -y github:danielgolden/critique-axi end <url>` when the review is finished.
6. `Send & End` ends the session. Its final feedback is still delivered once. After that response, polling stops, and the agent must not reopen the session uninvited. Deliver any remaining updates directly in this conversation.

## Commands & rules

- Run `npx -y github:danielgolden/critique-axi <url>` (e.g. `npx -y github:danielgolden/critique-axi http://localhost:3000`) to open or resume a review session on a running dev server. If the user explicitly ended the session from the browser, this refuses to reopen it and explains why instead of reopening uninvited - pass `--reopen` only when the user asks for further review or something important needs their visual attention
- Run `npx -y github:danielgolden/critique-axi poll <url>` to wait for user feedback. It long-polls and stays silent until the user sends feedback or ends the session, so leave it running - never kill it. The only exception is a fatal artifact_failures response, which means the review surface itself could not be used. Keep the poll in the foreground by default and let it return the feedback directly to the agent. A background poll is allowed only through a harness-native tracked background-job facility whose completion result is guaranteed to resume or notify the same agent. Never use `nohup`, shell `&`, `disown`, redirected fire-and-forget processes, or a detached terminal without an explicit verified callback merely to keep polling alive. If the harness has no completion-aware background facility, use the foreground poll or first wire a verified wake callback into the surrounding supervisor. Do not tell the user the artifact is being monitored until that wake path is live. If the poll gets killed or times out anyway, just re-run it - queued feedback is never lost. `Send & End` ends the session. Its final feedback is still delivered once. After that response, polling stops, and the agent must not reopen the session uninvited.
- Run `npx -y github:danielgolden/critique-axi end <url>` to end a session as the agent - ending it this way still allows a plain reopen later. When the user ends it from the browser instead, a later `npx -y github:danielgolden/critique-axi <url>` refuses to reopen it without `--reopen`
- Run `npx -y github:danielgolden/critique-axi stop` to shut down the background server (it also self-stops when idle or after the last session ends with nothing connected)
- Use critique-axi when the user wants to visually review, annotate, or give feedback on the UI of an app running on a local dev server, through a browser-based feedback loop
