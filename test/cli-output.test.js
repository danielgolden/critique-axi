import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { AxiError } from "axi-sdk-js";

process.env.INTERACTIVE_UI_HOST = "127.0.0.1";
process.env.INTERACTIVE_UI_LINK_HOST = "127.0.0.1";

import {
  collapseHomeDirectory,
  computeCopilotCliHookUpdate,
  createCopilotCliAmbientContextScript,
  createCopilotCliSessionStartHook,
  createHomeOutput,
  createOpenOutput,
  createPollOutput,
  createServerSpawnOptions,
  createUserEndedOpenOutput,
  detectInvokingAgent,
  fetchJson,
  getCommandHelp,
  normalizeArgv,
  pollInterruptedText,
  pollWaitBannerText,
  pollWaitTickText,
  resolveCopilotHookDir,
  resolveHookHomeDir,
  resolveServerEntry,
  shutdownServerOnPort,
  shouldForceRestartForLocalBuild,
  shouldKillProcessOnPort,
  shouldNarratePollWaitTicks,
  shouldOpenBrowser,
  shouldRestartServer,
  startPollWaitReporter,
  stopCommand,
  VERSION,
} from "../src/cli.js";
import { resolveVsCodeSettingsFile } from "../src/plugin.js";
import { serve } from "../src/server.js";
import { sessionKey } from "../src/session-store.js";

async function waitForPollListening(base, key, timeoutMs = 10_000) {
  const controller = new AbortController();
  const res = await fetch(`${base}/events/${key}`, { signal: controller.signal });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  try {
    while (true) {
      const match = buffer.match(/^event: agent-presence\ndata: (.+)\n\n/m);
      if (match) {
        buffer = buffer.replace(match[0], "");
        if (JSON.parse(match[1]).state === "listening") return;
        continue;
      }
      const remaining = Math.max(1, deadline - Date.now());
      let timer;
      let value;
      let done;
      try {
        ({ value, done } = await Promise.race([
          reader.read(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("timed out waiting for listening presence")), remaining);
          }),
        ]));
      } finally {
        clearTimeout(timer);
      }
      if (done) throw new Error("presence stream closed before listening");
      buffer += decoder.decode(value, { stream: true });
    }
  } finally {
    controller.abort();
  }
}

/** @returns {NodeJS.ProcessEnv} */
function setupHooksEnv(homeDir, stateDir) {
  // eslint-disable-next-line no-unused-vars
  const { COPILOT_HOME, ...env } = process.env;
  return { ...env, HOME: homeDir, INTERACTIVE_UI_STATE_DIR: stateDir };
}

function assertObservablePollWakePath(text) {
  assert.match(text, /Keep the poll in the foreground by default/i);
  assert.match(text, /return the feedback directly to the agent/i);
  assert.match(text, /harness-native tracked background-job facility/i);
  assert.match(text, /guaranteed to resume or notify the same agent/i);
  assert.match(text, /Never use `nohup`/);
  assert.match(text, /shell `&`/);
  assert.match(text, /`disown`/);
  assert.match(text, /redirected fire-and-forget processes/);
  assert.match(text, /detached terminal without an explicit verified callback/);
  assert.match(text, /no completion-aware background facility/i);
  assert.match(text, /verified wake callback into the surrounding supervisor/i);
  assert.match(text, /Do not tell the user the artifact is being monitored until that wake path is live/i);
  assert.doesNotMatch(text, /foreground command may run.*run the poll as a background task/i);
}

test("CLI version tracks package.json so release-please bumps reach the published binary", async () => {
  const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(VERSION, packageJson.version);
});

test("home output teaches agents when and how to use interactive-ui", () => {
  const output = createHomeOutput({ bin: `${os.homedir()}/.local/bin/interactive-ui`, sessions: [] });

  assert.equal(output.bin, "~/.local/bin/interactive-ui");
  assert.match(output.description, /interactive-ui/);
  assert.match(output.description, /annotate and give feedback/);
  assert.match(output.description, /running dev server/);
  assert.deepEqual(output.sessions, []);
  assert.equal("use_cases" in output, false);
  assert.equal("example_use_cases" in output, false);
  assert.equal("artifact_guidance" in output, false);
  assert.ok(output.help.some((item) => item.includes("interactive-ui <url>")));
  assert.ok(output.help.some((item) => item.includes("browser-based feedback loop")));
});

test("home output warns agents that poll needs an observable wake path", () => {
  const output = createHomeOutput({ bin: "interactive-ui", sessions: [] });
  const pollHelp = output.help.find((item) => item.includes("interactive-ui poll <url>"));

  assert.ok(pollHelp, "home help mentions the poll command");
  assert.match(pollHelp, /long-poll/);
  assert.match(pollHelp, /stays silent/);
  assert.match(pollHelp, /never kill it/);
  assertObservablePollWakePath(pollHelp);
  assert.doesNotMatch(pollHelp, /Codex/);
  assert.match(pollHelp, /re-run/);
  assert.match(pollHelp, /queued feedback is never lost/);
  assert.match(pollHelp, /`Send & End` ends the session/);
  assert.match(pollHelp, /final feedback is still delivered once/);
  assert.doesNotMatch(pollHelp, /above 10 minutes/);
});

test("ambient and per-artifact output never nags about installing the plugin", () => {
  // Home output loads on every session and open/poll run constantly; setup belongs in the
  // setup surfaces only, so an install prompt here would be pure recurring token cost.
  const home = createHomeOutput({ bin: "interactive-ui", sessions: [] });

  assert.doesNotMatch(JSON.stringify(home), /setup plugin/);
  assert.doesNotMatch(JSON.stringify(home), /setup hooks/);
});

test("home output tailors poll guidance when invoked under Codex", () => {
  const output = createHomeOutput({ bin: "interactive-ui", sessions: [], agent: "codex" });
  const pollHelp = output.help.find((item) => item.includes("interactive-ui poll <url>"));

  assertObservablePollWakePath(pollHelp);
  assert.match(pollHelp, /Codex detected/);
  assert.match(pollHelp, /keep the poll attached to the active turn/);
});

test("home output keeps static skill poll guidance safe and agent-neutral", () => {
  const output = createHomeOutput({ bin: "interactive-ui", sessions: [], agent: "static" });
  const pollHelp = output.help.find((item) => item.includes("interactive-ui poll <url>"));

  assertObservablePollWakePath(pollHelp);
  assert.doesNotMatch(pollHelp, /keep the poll attached to the active turn/i);
  assert.doesNotMatch(pollHelp, /Codex detected/);
  assert.match(pollHelp, /queued feedback is never lost/);
});

test("invoking agent detection recognizes Codex runtime markers only", () => {
  assert.equal(detectInvokingAgent({ PATH: "/bin", CODEX_SANDBOX: "seatbelt" }), "codex");
  assert.equal(detectInvokingAgent({ PATH: "/bin", CODEX_THREAD_ID: "thread" }), "codex");
  assert.equal(detectInvokingAgent({ PATH: "/bin", CODEX_HOME: "/tmp/codex" }), "generic");
  assert.equal(detectInvokingAgent({ PATH: "/bin", CODEX_EXPERIMENTAL_FEATURE: "1" }), "generic");
  assert.equal(detectInvokingAgent({ PATH: "/bin" }), "generic");
});

test("top-level help renders static home output without dynamic sessions", async () => {
  const stateDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-help-test-`);
  try {
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("../bin/interactive-ui.js", import.meta.url)), "--help"],
      {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        encoding: "utf8",
        env: { ...process.env, INTERACTIVE_UI_STATE_DIR: stateDir },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /interactive-ui <url>/);
    assert.match(result.stdout, /never kill it/);
    assert.match(result.stdout, /queued feedback is never lost/);
    assert.doesNotMatch(result.stdout, /above 10 minutes/);
    assert.doesNotMatch(result.stdout, /sessions\[/);
    assert.doesNotMatch(result.stdout, /Known IDs/);
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test("home directory collapse tolerates Windows mixed separators", () => {
  assert.equal(
    collapseHomeDirectory("C:\\Users\\runneradmin/.local/bin/interactive-ui", "C:\\Users\\runneradmin"),
    "~/.local/bin/interactive-ui",
  );
  assert.equal(
    collapseHomeDirectory("C:\\Users\\runneradmin\\.local\\bin\\interactive-ui", "C:\\Users\\runneradmin"),
    "~/.local/bin/interactive-ui",
  );
});

test("open output keeps the user URL in session data and next_step focused on polling", () => {
  const output = createOpenOutput({
    url: "http://localhost:3000",
    sessionUrl: "http://localhost:4387/session/abc123",
    status: "opened",
  });

  assert.equal(output.session.url, "http://localhost:3000");
  assert.equal(output.session.session_url, "http://localhost:4387/session/abc123");
  assert.equal(output.session.status, "opened");
  // Keyword-level lock on the load-bearing semantics of this agent-facing string:
  // poll now (not the user-facing URL), never kill the poll, no --timeout-ms, and the
  // reopen etiquette. Sentence-level phrasing is free to change without touching this test.
  assert.doesNotMatch(output.next_step, /Tell the user (?:to open|to visit)/i);
  assert.doesNotMatch(output.next_step, /http:\/\/localhost:4387\/session\/abc123/);
  assert.match(output.next_step, /Do not respond to the user just yet\. Now you must run/);
  assert.match(output.next_step, /interactive-ui poll http:\/\/localhost:3000/);
  assert.doesNotMatch(output.next_step, /layout_warnings/);
  assert.match(output.next_step, /never kill it/);
  assertObservablePollWakePath(output.next_step);
  assert.doesNotMatch(output.next_step, /Codex/);
  assert.match(output.next_step, /queued feedback is never lost/);
  assert.match(output.next_step, /Do not pass --timeout-ms/);
  assert.match(output.next_step, /If the user ends the session, stop polling and do not reopen it/);
  assert.match(output.next_step, /--reopen/);
});

test("open output gives Codex the shared wake-path contract plus an attached-turn warning", () => {
  const output = createOpenOutput({
    url: "http://localhost:3000",
    sessionUrl: "http://localhost:4387/session/abc123",
    status: "opened",
    agent: "codex",
  });

  assertObservablePollWakePath(output.next_step);
  assert.match(output.next_step, /Codex detected/);
  assert.match(output.next_step, /keep the poll attached to the active turn/);
});

test("a user-ended open refuses with a status agents can branch on, not a URL to open", () => {
  const output = createUserEndedOpenOutput({
    url: "http://localhost:3000",
    sessionUrl: "http://localhost:4387/session/abc123",
  });

  assert.equal(output.session.url, "http://localhost:3000");
  assert.equal(output.session.status, "user-ended");
  assert.match(output.next_step, /user explicitly ended this session from the browser/);
  assert.match(output.next_step, /did not reopen it/);
  assert.match(output.next_step, /Do not reopen unless the user asks for further review/);
  assert.match(output.next_step, /interactive-ui http:\/\/localhost:3000 --reopen/);
});

test("poll help requires an observable wake path", () => {
  const help = getCommandHelp("poll");

  assert.match(help, /long-polls indefinitely/);
  assert.match(help, /stays silent/);
  assert.match(help, /never kill it/);
  assertObservablePollWakePath(help);
  assert.doesNotMatch(help, /Codex/);
  assert.match(help, /queued feedback is never lost/);
  assert.match(help, /Do not pass --timeout-ms/);
  assert.match(help, /tests and debugging only/);
  assert.match(help, /`Send & End` ends the session/);
  assert.match(help, /final feedback is still delivered once/);
  assert.doesNotMatch(help, /above 10 minutes/);
});

test("poll help is Codex-aware when requested", () => {
  const help = getCommandHelp("poll", { agent: "codex" });

  assertObservablePollWakePath(help);
  assert.match(help, /Codex detected/);
  assert.match(help, /keep the poll attached to the active turn/);
});

test("feedback next step keeps the next poll completion observable", () => {
  const output = createPollOutput({
    file: "/tmp/report.html",
    response: { status: "feedback", dom_snapshot: "", prompts: [] },
  });

  assert.equal("artifact_failures" in output, false);
  assert.equal("layout_warnings" in output, false);
  assert.match(output.next_step, /never kill it/);
  assert.match(output.next_step, /without --timeout-ms/);
  assertObservablePollWakePath(output.next_step);
  assert.doesNotMatch(output.next_step, /Codex/);
  assert.match(output.next_step, /queued feedback is never lost/);
  assert.match(output.next_step, /Do not respond to the user just yet\. Now you must run/);
  assert.doesNotMatch(output.next_step, /above 10 minutes/);
});

test("feedback next step is Codex-aware when requested", () => {
  const output = createPollOutput({
    file: "/tmp/report.html",
    response: { status: "feedback", dom_snapshot: "", prompts: [] },
    agent: "codex",
  });

  assertObservablePollWakePath(output.next_step);
  assert.match(output.next_step, /Codex detected/);
  assert.match(output.next_step, /keep the poll attached to the active turn/);
});

test("detected layout warnings never appear in poll output", () => {
  const output = createPollOutput({
    file: "/tmp/report.html",
    response: {
      status: "feedback",
      dom_snapshot: "",
      prompts: [{ uid: "", prompt: "Tighten the header", selector: "h1", tag: "annotation", text: "Header" }],
    },
  });

  assert.equal("layout_warnings" in output, false);
  assert.equal("artifact_failures" in output, false);
  assert.match(output.next_step, /Apply the requested changes/);
});

test("a fatal artifact failure is the only thing that reaches the agent without user action", () => {
  const output = createPollOutput({
    file: "/tmp/report.html",
    response: {
      status: "feedback",
      dom_snapshot: "",
      prompts: [],
      artifact_failures: [
        { kind: "artifact-asset-unavailable", detail: "<img> could not load /artifact/x/logo.png", severity: "fatal" },
      ],
    },
  });

  assert.ok("artifact_failures" in output);
  assert.equal(output.artifact_failures.length, 1);
  assert.match(output.next_step, /1 fatal failure detected/);
  assert.match(output.next_step, /the review surface could not be used/);
  assert.match(output.next_step, /artifact-asset-unavailable/);
});

test("image-attachment feedback tells agents to open the local image paths", () => {
  const output = createPollOutput({
    file: "/tmp/report.html",
    response: {
      status: "feedback",
      dom_snapshot: "",
      prompts: [
        {
          uid: "1",
          prompt: "Match this mock",
          selector: "header",
          tag: "header",
          text: "",
          attachments: [
            {
              id: "a".repeat(64) + ".png",
              type: "image",
              path: "/state/attachments/k/" + "a".repeat(64) + ".png",
              mime: "image/png",
              bytes: 1234,
              width: 800,
              height: 600,
              name: "mock.png",
            },
          ],
        },
      ],
    },
  });

  assert.match(output.next_step, /image attachments/);
  assert.match(output.next_step, /`attachments` array/);
  assert.match(output.next_step, /absolute local `path`/);
});

test("feedback without attachments does not mention image attachments", () => {
  const output = createPollOutput({
    file: "/tmp/report.html",
    response: {
      status: "feedback",
      dom_snapshot: "",
      prompts: [{ uid: "1", prompt: "Tweak this", selector: "h1", tag: "h1", text: "" }],
    },
  });
  assert.doesNotMatch(output.next_step, /image attachments/);
});

test("feedback with a React source hint tells the agent to use it directly", () => {
  const output = createPollOutput({
    file: "/tmp/report.html",
    response: {
      status: "feedback",
      dom_snapshot: "",
      prompts: [
        {
          uid: "1",
          prompt: "Make this bigger",
          selector: "button",
          tag: "button",
          text: "Submit",
          source: { componentName: "SubmitButton", file: "src/Form.tsx", line: 42 },
        },
      ],
    },
  });

  assert.match(output.next_step, /`source` field/);
  assert.match(output.next_step, /file:line/);
});

test("feedback without a source hint does not mention it", () => {
  const output = createPollOutput({
    file: "/tmp/report.html",
    response: {
      status: "feedback",
      dom_snapshot: "",
      prompts: [{ uid: "1", prompt: "Tweak this", selector: "h1", tag: "h1", text: "" }],
    },
  });
  assert.doesNotMatch(output.next_step, /`source` field/);
});

test("a poll reporting the session ended by the user tells the agent to stop and not reopen", () => {
  const output = createPollOutput({
    file: "/tmp/report.html",
    response: { status: "ended", ended_by: "user" },
  });

  assert.equal(output.session.status, "ended");
  assert.equal(output.session.ended_by, "user");
  assert.match(output.next_step, /user ended this session/);
  assert.match(output.next_step, /Stop polling/);
  assert.match(output.next_step, /do not run `interactive-ui \/tmp\/report\.html` to reopen it/);
  assert.match(output.next_step, /deliver any remaining updates directly in this conversation/i);
  assert.match(output.next_step, /interactive-ui \/tmp\/report\.html --reopen/);
});

test("a poll reporting an agent-ended session allows a plain reopen if still needed", () => {
  const output = createPollOutput({
    file: "/tmp/report.html",
    response: { status: "ended", ended_by: "agent" },
  });

  assert.equal(output.session.ended_by, "agent");
  assert.match(output.next_step, /Stop polling/);
  assert.match(output.next_step, /interactive-ui \/tmp\/report\.html`\s+to open a fresh session/);
  assert.doesNotMatch(output.next_step, /--reopen/);
});

test("the final feedback batch before a user end flags session_ended and skips the reopen instruction", () => {
  const output = createPollOutput({
    file: "/tmp/report.html",
    response: {
      status: "feedback",
      dom_snapshot: "",
      prompts: [{ uid: "", prompt: "Parting feedback", selector: "", tag: "message", text: "bye" }],
      session_ended: true,
      ended_by: "user",
    },
  });

  assert.equal(output.session.session_ended, true);
  assert.equal(output.session.ended_by, "user");
  assert.match(output.next_step, /last feedback before the user ended the session/);
  assert.match(output.next_step, /Stop polling \/tmp\/report\.html and do not reopen it/);
  assert.match(output.next_step, /interactive-ui \/tmp\/report\.html --reopen/);
  assert.doesNotMatch(output.next_step, /reload or re-open/);
});

test("the final feedback batch before an agent end preserves ended_by and allows plain reopen", () => {
  const output = createPollOutput({
    file: "/tmp/report.html",
    response: {
      status: "feedback",
      dom_snapshot: "",
      prompts: [{ uid: "", prompt: "Parting feedback", selector: "", tag: "message", text: "bye" }],
      session_ended: true,
      ended_by: "agent",
    },
  });

  assert.equal(output.session.session_ended, true);
  assert.equal(output.session.ended_by, "agent");
  assert.match(output.next_step, /last feedback before the session ended/);
  assert.match(output.next_step, /interactive-ui \/tmp\/report\.html`\s+to open a fresh session/);
  assert.doesNotMatch(output.next_step, /--reopen/);
  assert.doesNotMatch(output.next_step, /user ended this session/);
});

test("final user-ended feedback still reports a fatal artifact failure without reopening", () => {
  const output = createPollOutput({
    file: "/tmp/report.html",
    response: {
      status: "feedback",
      prompts: [],
      artifact_failures: [{ kind: "artifact-unavailable", detail: "HTTP 404", severity: "fatal" }],
      session_ended: true,
      ended_by: "user",
    },
  });

  assert.match(output.next_step, /fatal failure/);
  assert.match(output.next_step, /confirm it renders without reopening this ended session/);
  assert.doesNotMatch(output.next_step, /--reopen/);
});

test("final agent-ended feedback points a fatal artifact failure at a fresh session", () => {
  const output = createPollOutput({
    file: "/tmp/report.html",
    response: {
      status: "feedback",
      prompts: [],
      artifact_failures: [{ kind: "artifact-unavailable", detail: "HTTP 404", severity: "fatal" }],
      session_ended: true,
      ended_by: "agent",
    },
  });

  assert.match(output.next_step, /fatal failure/);
  assert.match(output.next_step, /to open a fresh session/);
});

test("poll wait messages tell watching agents the silence is normal", () => {
  const banner = pollWaitBannerText("/tmp/report.html");
  assert.match(banner, /\[interactive-ui\]/);
  assert.match(banner, /Long-polling for user feedback/);
  assert.match(banner, /stays silent/);
  assert.match(banner, /leave it running/i);
  assert.match(banner, /queued feedback is never lost/);

  const tick = pollWaitTickText(3 * 60_000);
  assert.match(tick, /\[interactive-ui\]/);
  assert.match(tick, /Still waiting for user feedback \(3m\)/);
  assert.match(tick, /leave this running/i);

  const interrupted = pollInterruptedText("/tmp/report.html");
  assert.match(interrupted, /\[interactive-ui\]/);
  assert.match(interrupted, /Poll interrupted/);
  assert.match(interrupted, /user may still be reviewing/);
  assert.match(interrupted, /interactive-ui poll \/tmp\/report\.html/);
  assert.match(interrupted, /queued feedback is never lost/);
});

test("poll wait reporter writes a banner immediately and heartbeats on an interval", async () => {
  const lines = [];
  const reporter = startPollWaitReporter({
    file: "/tmp/report.html",
    write: (line) => {
      lines.push(line);
    },
    intervalMs: 5,
  });

  try {
    assert.equal(lines.length, 1);
    assert.match(lines[0], /Long-polling for user feedback/);

    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.ok(lines.length >= 2, "emits heartbeat lines while waiting");
    assert.match(lines[1], /Still waiting for user feedback/);
  } finally {
    reporter.stop();
  }

  const countAfterStop = lines.length;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(lines.length, countAfterStop, "stops heartbeating after stop()");
});

test("poll wait reporter still banners without ticks when narration is off", async () => {
  const lines = [];
  const reporter = startPollWaitReporter({
    file: "/tmp/report.html",
    write: (line) => {
      lines.push(line);
    },
    intervalMs: 5,
    narrateTicks: false,
  });

  try {
    assert.equal(lines.length, 1, "the one-shot not-hung banner is unconditional");
    assert.match(lines[0], /Long-polling for user feedback/);

    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(lines.length, 1, "suppresses the recurring heartbeat lines");
  } finally {
    reporter.stop();
  }
});

test("shouldNarratePollWaitTicks heartbeats only in an interactive terminal", () => {
  assert.equal(shouldNarratePollWaitTicks({ isTTY: true }), true);
  assert.equal(shouldNarratePollWaitTicks({ isTTY: undefined }), false);
  assert.equal(shouldNarratePollWaitTicks({ isTTY: false }), false);
});

test("spawned poll with piped stderr banners once and leaves re-run guidance when killed", async () => {
  const stateDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-poll-wait-test-`);
  const server = await serve({ port: 0, stateFile: `${stateDir}/state.json`, version: VERSION });
  const base = `http://127.0.0.1:${server.port}`;
  const artifact = "http://127.0.0.1:1";
  try {
    const sessionResponse = await fetch(`${base}/api/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: artifact }),
    });
    assert.ok(sessionResponse.ok, "session opens");

    const key = sessionKey(artifact);

    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL("../bin/interactive-ui.js", import.meta.url)), "poll", artifact],
      {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        env: { ...process.env, INTERACTIVE_UI_STATE_DIR: stateDir, INTERACTIVE_UI_PORT: String(server.port) },
      },
    );

    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    await waitForPollListening(base, key);
    assert.equal(
      stderr.match(/Long-polling for user feedback/g)?.length,
      1,
      "piped stderr still gets the one-shot not-hung banner",
    );
    assert.doesNotMatch(stderr, /Still waiting for user feedback/, "the banner carries no immediate wait tick");

    // Wait for "close" rather than "exit": "exit" can fire while the final stderr chunk is
    // still in flight, so asserting on stderr at "exit" races the guidance message.
    const closed = new Promise((resolve) => child.on("close", (code, signal) => resolve({ code, signal })));
    child.kill("SIGTERM");
    await closed;

    // Windows terminates Node child processes directly instead of delivering SIGTERM
    // to the child process's JavaScript signal handler.
    if (process.platform !== "win32") {
      assert.match(stderr, /Poll interrupted/);
      assert.match(stderr, /queued feedback is never lost/);
    }
  } finally {
    await server.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test("waiting next step reassures agents that re-running poll loses nothing", () => {
  const output = createPollOutput({
    file: "/tmp/report.html",
    response: { status: "waiting" },
  });

  assert.match(output.next_step, /interactive-ui poll \/tmp\/report\.html/);
  assert.match(output.next_step, /without --timeout-ms/);
  assert.match(output.next_step, /queued feedback is never lost/);
});

test("bare-word and URL arguments normalize to the hidden open command", () => {
  // A bare non-flag first arg always normalizes to `open`, regardless of whether it looks like
  // a URL - `openCommand` is what actually validates it via `canonicalTarget`.
  assert.deepEqual(normalizeArgv(["report.html"]), ["open", "report.html"]);
  assert.deepEqual(normalizeArgv(["http://localhost:3000"]), ["open", "http://localhost:3000"]);
  // A flag-prefixed first arg only normalizes to `open` when some argument looks URL-shaped.
  assert.deepEqual(normalizeArgv(["--no-open", "http://localhost:3000"]), [
    "open",
    "--no-open",
    "http://localhost:3000",
  ]);
  assert.deepEqual(normalizeArgv(["--no-open", "report.html"]), ["--no-open", "report.html"]);
  assert.deepEqual(normalizeArgv(["poll", "http://localhost:3000"]), ["poll", "http://localhost:3000"]);
  assert.deepEqual(normalizeArgv(["setup", "hooks"]), ["setup", "hooks"]);
  assert.deepEqual(normalizeArgv(["--help"]), ["--help"]);
});

test("SDK reserved commands pass through instead of normalizing to open", () => {
  assert.deepEqual(normalizeArgv(["update"]), ["update"]);
  assert.deepEqual(normalizeArgv(["update", "--check"]), ["update", "--check"]);
  assert.deepEqual(normalizeArgv(["update", "--help"]), ["update", "--help"]);
});

test("setup hooks resolves HOME before platform-specific user profile variables", () => {
  assert.equal(
    resolveHookHomeDir({ HOME: "/tmp/interactive-ui-home", USERPROFILE: "C:\\Users\\runneradmin" }, "/fallback"),
    "/tmp/interactive-ui-home",
  );
});

test("setup hooks resolves Copilot hook directory from COPILOT_HOME first", () => {
  assert.equal(
    resolveCopilotHookDir({ COPILOT_HOME: "/tmp/copilot-home", HOME: "/tmp/home" }),
    path.join("/tmp/copilot-home", "hooks"),
  );
  assert.equal(resolveCopilotHookDir({ HOME: "/tmp/home" }), path.join("/tmp/home", ".copilot", "hooks"));
});

test("setup hooks creates a Copilot CLI hook that injects additional context", () => {
  const hook = createCopilotCliSessionStartHook();
  const [updated, changed] = computeCopilotCliHookUpdate(
    {
      version: 1,
      hooks: {
        sessionStart: [{ type: "command", bash: "echo keep-me" }],
      },
    },
    hook,
  );

  assert.equal(changed, true);
  assert.equal(updated.version, 1);
  assert.equal(updated.hooks.sessionStart.length, 2);
  assert.equal(updated.hooks.sessionStart[0].bash, "echo keep-me");
  assert.match(updated.hooks.sessionStart[1].bash, /additionalContext/);
  assert.match(updated.hooks.sessionStart[1].powershell, /additionalContext/);
  assert.match(updated.hooks.sessionStart[1].bash, /interactive-ui/);
  assert.equal(updated.hooks.sessionStart[1].timeoutSec, 10);

  const [unchanged, unchangedFlag] = computeCopilotCliHookUpdate(updated, hook);
  assert.equal(unchangedFlag, false);
  assert.equal(unchanged, updated);
});

test("Copilot CLI ambient context script wraps interactive-ui output as hook JSON", async () => {
  const tempDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-copilot-hook-`);
  try {
    const fakeCli = path.join(tempDir, "fake-interactive-ui.js");
    await writeFile(fakeCli, 'console.log("sessions: []");\n', "utf8");
    const command = `"${process.execPath}" "${fakeCli}"`;
    const result = spawnSync(process.execPath, ["-e", createCopilotCliAmbientContextScript(command)], {
      encoding: "utf8",
    });

    assert.equal(result.status, 0, result.stderr || result.stdout);
    const output = JSON.parse(result.stdout);
    assert.match(output.additionalContext, /## AXI ambient context: interactive-ui/);
    assert.match(output.additionalContext, /sessions: \[\]/);
  } finally {
    await rm(tempDir, { force: true, recursive: true });
  }
});

test("setup hooks installs agent session hooks explicitly", async () => {
  const stateDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-setup-state-`);
  const homeDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-setup-home-`);
  try {
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("../bin/interactive-ui.js", import.meta.url)), "setup", "hooks"],
      {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        encoding: "utf8",
        env: setupHooksEnv(homeDir, stateDir),
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /hooks:/);
    assert.match(result.stdout, /status: installed/);
    assert.match(result.stdout, /GitHub Copilot CLI/);
    assert.match(result.stdout, /Restart your agent session/);
    assert.ok(existsSync(`${homeDir}/.claude/settings.json`));
    assert.ok(existsSync(`${homeDir}/.copilot/hooks/interactive-ui.json`));

    const copilotHook = JSON.parse(await readFile(`${homeDir}/.copilot/hooks/interactive-ui.json`, "utf8"));
    assert.equal(copilotHook.version, 1);
    assert.equal(copilotHook.hooks.sessionStart.length, 1);
    assert.match(copilotHook.hooks.sessionStart[0].bash, /additionalContext/);
    assert.match(copilotHook.hooks.sessionStart[0].powershell, /additionalContext/);
  } finally {
    await rm(stateDir, { force: true, recursive: true });
    await rm(homeDir, { force: true, recursive: true });
  }
});

test("setup hooks exits with an error when hook installation fails", async () => {
  const stateDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-setup-fail-state-`);
  const homeDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-setup-fail-home-`);
  try {
    await mkdir(`${homeDir}/.claude`, { recursive: true });
    await writeFile(`${homeDir}/.claude/settings.json`, "{ invalid json", "utf8");

    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("../bin/interactive-ui.js", import.meta.url)), "setup", "hooks"],
      {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        encoding: "utf8",
        env: setupHooksEnv(homeDir, stateDir),
      },
    );

    const output = `${result.stdout}\n${result.stderr}`;
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(output, /hook/i);
    assert.doesNotMatch(result.stdout, /status: installed/);
  } finally {
    await rm(stateDir, { force: true, recursive: true });
    await rm(homeDir, { force: true, recursive: true });
  }
});

// `copilot` is a real binary on developer machines; an empty PATH keeps `setup plugin`
// from registering the plugin into the tester's own Copilot CLI.
function setupPluginEnv(homeDir, stateDir, pathDir) {
  const env = setupHooksEnv(homeDir, stateDir);
  delete env.APPDATA;
  delete env.XDG_CONFIG_HOME;
  return { ...env, PATH: pathDir, Path: pathDir };
}

function runSetupPlugin(homeDir, stateDir, pathDir) {
  return spawnSync(
    process.execPath,
    [fileURLToPath(new URL("../bin/interactive-ui.js", import.meta.url)), "setup", "plugin"],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      encoding: "utf8",
      env: setupPluginEnv(homeDir, stateDir, pathDir),
    },
  );
}

async function writeCopilotCommandStub(pathDir, options) {
  const source = `
const fs = require("node:fs");
const options = ${JSON.stringify(options)};
const args = process.argv.slice(2);
const command = args.slice(0, 2).join(" ");
if (command === "plugins list") {
  if (options.invalidList) {
    process.stdout.write("not json\\n");
  } else {
    const records = [{ kind: "plugin", name: "interactive-ui-tools", source: "direct" }];
    if (options.installedSource && fs.existsSync(options.installedSource)) {
      records.push(options.listSourcePath
        ? { kind: "plugin", name: "interactive-ui", sourcePath: fs.readFileSync(options.installedSource, "utf8") }
        : { kind: "plugin", name: "interactive-ui", source: "direct" });
    }
    process.stdout.write(JSON.stringify(records));
  }
  process.exit(0);
}
if (command === "plugin install") {
  if (options.installFails) {
    process.stderr.write("replacement failed\\n");
    process.exit(1);
  }
  const pluginRoot = args[2];
  if (options.installedSource) fs.writeFileSync(options.installedSource, pluginRoot);
  if (options.copilotConfig) {
    fs.writeFileSync(options.copilotConfig, JSON.stringify({
      installedPlugins: [{ name: "interactive-ui", source: { source: "local", path: pluginRoot } }],
    }));
  }
  if (options.installLog) fs.appendFileSync(options.installLog, "install\\n");
  process.exit(0);
}
process.exit(1);
`;
  if (process.platform === "win32") {
    const script = path.join(pathDir, "copilot-stub.cjs");
    await writeFile(script, source, "utf8");
    await writeFile(path.join(pathDir, "copilot.cmd"), `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`, "utf8");
    return;
  }
  await writeFile(path.join(pathDir, "copilot"), `#!${process.execPath}\n${source}`, {
    encoding: "utf8",
    mode: 0o755,
  });
}

test("setup plugin registers the installed package in the clients that are present", async () => {
  const stateDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-state-`);
  const homeDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-home-`);
  const pathDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-path-`);
  try {
    await mkdir(`${homeDir}/.cursor`, { recursive: true });

    const result = runSetupPlugin(homeDir, stateDir, pathDir);

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /name: interactive-ui/);
    assert.match(result.stdout, /cursor,registered/);
    // No VS Code settings and no copilot binary in this environment.
    assert.match(result.stdout, /vscode,absent/);
    assert.match(result.stdout, /copilot,absent/);

    // The registered slot points at the package root, which is where plugin.json lives.
    const linked = await realpath(`${homeDir}/.cursor/plugins/local/interactive-ui`);
    assert.equal(linked, await realpath(fileURLToPath(new URL("..", import.meta.url))));
    assert.ok(existsSync(`${linked}/plugin.json`));
    assert.ok(existsSync(`${linked}/skills/interactive-ui/SKILL.md`));
  } finally {
    await rm(stateDir, { force: true, recursive: true });
    await rm(homeDir, { force: true, recursive: true });
    await rm(pathDir, { force: true, recursive: true });
  }
});

test("setup plugin registers VS Code without disturbing existing settings", async () => {
  const stateDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-vs-state-`);
  const homeDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-vs-home-`);
  const pathDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-vs-path-`);
  const settingsFile = resolveVsCodeSettingsFile({}, homeDir);
  try {
    await mkdir(path.dirname(settingsFile), { recursive: true });
    await writeFile(settingsFile, JSON.stringify({ "editor.fontSize": 13 }), "utf8");

    const first = runSetupPlugin(homeDir, stateDir, pathDir);
    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.match(first.stdout, /vscode,registered/);

    const settings = JSON.parse(await readFile(settingsFile, "utf8"));
    assert.equal(settings["editor.fontSize"], 13, "unrelated settings survive");
    const registered = Object.keys(settings["chat.pluginLocations"]);
    assert.equal(registered.length, 1);
    assert.ok(existsSync(`${registered[0]}/plugin.json`));

    // Re-running is a no-op rather than a duplicate registration.
    const second = runSetupPlugin(homeDir, stateDir, pathDir);
    assert.equal(second.status, 0, second.stderr || second.stdout);
    assert.match(second.stdout, /vscode,current/);
    assert.deepEqual(JSON.parse(await readFile(settingsFile, "utf8")), settings);
  } finally {
    await rm(stateDir, { force: true, recursive: true });
    await rm(homeDir, { force: true, recursive: true });
    await rm(pathDir, { force: true, recursive: true });
  }
});

test("setup plugin creates VS Code settings for a fresh installation", async () => {
  const stateDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-vs-fresh-state-`);
  const homeDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-vs-fresh-home-`);
  const pathDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-vs-fresh-path-`);
  const settingsFile = resolveVsCodeSettingsFile({}, homeDir);
  try {
    await mkdir(path.dirname(settingsFile), { recursive: true });

    const result = runSetupPlugin(homeDir, stateDir, pathDir);

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /vscode,registered/);
    const settings = JSON.parse(await readFile(settingsFile, "utf8"));
    const registered = Object.keys(settings["chat.pluginLocations"]);
    assert.equal(registered.length, 1);
    assert.ok(existsSync(`${registered[0]}/plugin.json`));
  } finally {
    await rm(stateDir, { force: true, recursive: true });
    await rm(homeDir, { force: true, recursive: true });
    await rm(pathDir, { force: true, recursive: true });
  }
});

test("setup plugin leaves unparseable VS Code settings alone", async () => {
  const stateDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-jsonc-state-`);
  const homeDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-jsonc-home-`);
  const pathDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-jsonc-path-`);
  const settingsFile = resolveVsCodeSettingsFile({}, homeDir);
  const original = '{\n  // VS Code settings allow comments\n  "editor.fontSize": 13,\n}\n';
  try {
    await mkdir(path.dirname(settingsFile), { recursive: true });
    await writeFile(settingsFile, original, "utf8");

    const result = runSetupPlugin(homeDir, stateDir, pathDir);

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /vscode,manual/);
    assert.equal(await readFile(settingsFile, "utf8"), original, "settings are not rewritten");
  } finally {
    await rm(stateDir, { force: true, recursive: true });
    await rm(homeDir, { force: true, recursive: true });
    await rm(pathDir, { force: true, recursive: true });
  }
});

test("setup plugin repairs Copilot registration without trusting list text", async () => {
  const stateDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-copilot-state-`);
  const homeDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-copilot-home-`);
  const pathDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-copilot-path-`);
  const installedSource = path.join(homeDir, "copilot-installed-source");
  const installLog = path.join(homeDir, "copilot-install-log");
  const copilotConfig = path.join(homeDir, ".copilot", "config.json");
  try {
    await mkdir(path.dirname(copilotConfig), { recursive: true });
    await writeFile(copilotConfig, '{"installedPlugins":[]}');
    await writeCopilotCommandStub(pathDir, { installedSource, installLog, copilotConfig });

    const first = runSetupPlugin(homeDir, stateDir, pathDir);

    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.match(first.stdout, /copilot,registered/);
    const pluginRoot = await realpath(fileURLToPath(new URL("..", import.meta.url)));
    assert.equal(await realpath(await readFile(installedSource, "utf8")), pluginRoot);

    const second = runSetupPlugin(homeDir, stateDir, pathDir);

    assert.equal(second.status, 0, second.stderr || second.stdout);
    assert.match(second.stdout, /copilot,current/);
    assert.equal(await realpath(await readFile(installedSource, "utf8")), pluginRoot);
    assert.equal(await readFile(installLog, "utf8"), "install\n");

    await writeFile(installedSource, "/stale/interactive-ui");
    await writeFile(
      copilotConfig,
      '{"installedPlugins":[{"name":"interactive-ui","source":{"source":"local","path":"/stale/interactive-ui"}}]}',
    );
    const repaired = runSetupPlugin(homeDir, stateDir, pathDir);

    assert.equal(repaired.status, 0, repaired.stderr || repaired.stdout);
    assert.match(repaired.stdout, /copilot,registered/);
    assert.equal(await realpath(await readFile(installedSource, "utf8")), pluginRoot);
    assert.equal(await readFile(installLog, "utf8"), "install\ninstall\n");
  } finally {
    await rm(stateDir, { force: true, recursive: true });
    await rm(homeDir, { force: true, recursive: true });
    await rm(pathDir, { force: true, recursive: true });
  }
});

test("setup plugin preserves Copilot registration when replacement fails", async () => {
  const stateDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-copilot-failure-state-`);
  const homeDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-copilot-failure-home-`);
  const pathDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-copilot-failure-path-`);
  const installedSource = path.join(homeDir, "copilot-installed-source");
  const originalSource = "/working/interactive-ui";
  try {
    await writeFile(installedSource, originalSource);
    await writeCopilotCommandStub(pathDir, { installedSource, listSourcePath: true, installFails: true });

    const result = runSetupPlugin(homeDir, stateDir, pathDir);

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /copilot,failed/);
    assert.equal(await readFile(installedSource, "utf8"), originalSource);
  } finally {
    await rm(stateDir, { force: true, recursive: true });
    await rm(homeDir, { force: true, recursive: true });
    await rm(pathDir, { force: true, recursive: true });
  }
});

test("setup plugin does not install when Copilot records are invalid", async () => {
  const stateDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-copilot-invalid-state-`);
  const homeDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-copilot-invalid-home-`);
  const pathDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-copilot-invalid-path-`);
  const installLog = path.join(homeDir, "copilot-install-log");
  try {
    await writeCopilotCommandStub(pathDir, { invalidList: true, installLog });

    const result = runSetupPlugin(homeDir, stateDir, pathDir);

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /copilot,manual/);
    assert.equal(existsSync(installLog), false);
  } finally {
    await rm(stateDir, { force: true, recursive: true });
    await rm(homeDir, { force: true, recursive: true });
    await rm(pathDir, { force: true, recursive: true });
  }
});

test("setup plugin isolates a client it cannot register from the ones it can", async () => {
  const stateDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-iso-state-`);
  const homeDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-iso-home-`);
  const pathDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-plugin-iso-path-`);
  const settingsFile = resolveVsCodeSettingsFile({}, homeDir);
  try {
    // A real directory in Cursor's slot is unregisterable - the same reported (not thrown)
    // path a Windows box without Developer Mode takes when link creation is refused.
    const occupied = `${homeDir}/.cursor/plugins/local/interactive-ui`;
    await mkdir(occupied, { recursive: true });
    await writeFile(`${occupied}/keep.txt`, "user content", "utf8");
    await mkdir(path.dirname(settingsFile), { recursive: true });
    await writeFile(settingsFile, JSON.stringify({ "editor.fontSize": 13 }), "utf8");

    const result = runSetupPlugin(homeDir, stateDir, pathDir);

    assert.equal(result.status, 0, "an unregisterable client never fails the command");
    assert.match(result.stdout, /cursor,manual/);
    assert.match(result.stdout, /vscode,registered/, "the other client is still registered");

    const settings = JSON.parse(await readFile(settingsFile, "utf8"));
    assert.equal(Object.keys(settings["chat.pluginLocations"]).length, 1);
    assert.equal(await readFile(`${occupied}/keep.txt`, "utf8"), "user content", "user content survives");
  } finally {
    await rm(stateDir, { force: true, recursive: true });
    await rm(homeDir, { force: true, recursive: true });
    await rm(pathDir, { force: true, recursive: true });
  }
});

test("setup rejects an unknown action and names both supported ones", async () => {
  const stateDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-setup-unknown-state-`);
  const homeDir = await mkdtemp(`${os.tmpdir()}/interactive-ui-setup-unknown-home-`);
  try {
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("../bin/interactive-ui.js", import.meta.url)), "setup", "everything"],
      {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        encoding: "utf8",
        env: setupHooksEnv(homeDir, stateDir),
      },
    );

    assert.notEqual(result.status, 0);
    const output = `${result.stdout}\n${result.stderr}`;
    assert.match(output, /setup hooks/);
    assert.match(output, /setup plugin/);
  } finally {
    await rm(stateDir, { force: true, recursive: true });
    await rm(homeDir, { force: true, recursive: true });
  }
});

test("server spawn options detach without inheriting invalid streams", () => {
  const options = createServerSpawnOptions();

  assert.equal(options.detached, true);
  assert.equal(options.stdio, "ignore");
});

test("server spawn options can persist detached server output to a log fd", () => {
  const options = createServerSpawnOptions(17);

  assert.equal(options.detached, true);
  assert.deepEqual(options.stdio, ["ignore", 17, 17]);
});

test("server entry resolves to a node-executable script that actually invokes run()", () => {
  // Running from source, the entry must be `bin/interactive-ui.js` (the only file in the
  // source tree that calls run() on import). In the published bundle only `dist/cli.mjs`
  // ships - it embeds the bin wrapper so it self-invokes. Either way, spawning the entry
  // with `node <entry> server` must boot the server, not silently load the module and exit.
  const entry = resolveServerEntry();
  assert.ok(existsSync(entry), `server entry must exist on disk, got: ${entry}`);
  // From source: bin/interactive-ui.js is present and preferred.
  assert.equal(entry, fileURLToPath(new URL("../bin/interactive-ui.js", import.meta.url)));
});

test("local built CLI opens force a server restart while source and installed runs do not", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));

  assert.equal(shouldForceRestartForLocalBuild(`${root}/dist/cli.mjs`, true), true);
  assert.equal(shouldForceRestartForLocalBuild(`${root}/bin/interactive-ui.js`, true), false);
  assert.equal(
    shouldForceRestartForLocalBuild("/usr/local/lib/node_modules/interactive-ui/dist/cli.mjs", false),
    false,
  );
});

test("shouldRestartServer reuses a server running the same version", () => {
  assert.equal(shouldRestartServer("0.1.4", { ok: true, version: "0.1.4" }), false);
});

test("shouldRestartServer restarts same-version interactive-ui servers when forced", () => {
  assert.equal(shouldRestartServer("0.1.4", { ok: true, app: "interactive-ui", version: "0.1.4" }, true), true);
  assert.equal(shouldRestartServer("0.1.4", { ok: true, app: "other", version: "0.1.4" }, true), false);
});

test("shouldRestartServer restarts when the running server reports a different version", () => {
  // Catches the upgrade scenario: client got bumped to 0.1.4 but a 0.1.3 server is still
  // holding the port from a previous invocation.
  assert.equal(shouldRestartServer("0.1.4", { ok: true, version: "0.1.3" }), true);
});

test("shouldRestartServer restarts when the running server predates the version handshake", () => {
  // Pre-handshake servers (any release older than this change) return `{ ok: true }` with
  // no version field. Treat that as "older than me" and restart so users actually get the
  // version they just installed.
  assert.equal(shouldRestartServer("0.1.4", { ok: true }), true);
});

test("shouldRestartServer does not restart when /health was unreachable", () => {
  // null = fetch failed; the caller should fall through to startServer instead of trying
  // to POST /shutdown against nothing.
  assert.equal(shouldRestartServer("0.1.4", null), false);
});

test("shouldKillProcessOnPort does not kill unidentified health responders", () => {
  assert.equal(shouldKillProcessOnPort("0.1.4", { ok: true, app: "other", version: "0.1.3" }), false);
});

test("shouldKillProcessOnPort kills pre-handshake interactive-ui servers after shutdown fails", () => {
  assert.equal(shouldKillProcessOnPort("0.1.4", { ok: true }), true);
});

test("shouldKillProcessOnPort only kills interactive-ui servers with a mismatched version", () => {
  assert.equal(shouldKillProcessOnPort("0.1.4", { ok: true, app: "interactive-ui", version: "0.1.3" }), true);
  assert.equal(shouldKillProcessOnPort("0.1.4", { ok: true, app: "interactive-ui", version: "0.1.4" }), false);
});

test("shutdownServerOnPort kills pre-handshake interactive-ui servers when shutdown does not free the port", async () => {
  let shutdowns = 0;
  let kills = 0;
  const portFreeResults = [false, true];

  const output = await shutdownServerOnPort(4387, {
    baseUrl: "http://127.0.0.1:4387",
    currentVersion: "0.1.4",
    fetchHealth: async () => ({ ok: true }),
    requestShutdown: async () => {
      shutdowns += 1;
    },
    waitForPortFree: async () => portFreeResults.shift() ?? false,
    killProcessOnPort: () => {
      kills += 1;
    },
    processMatchesInteractiveUi: () => true,
  });

  assert.equal(shutdowns, 1);
  assert.equal(kills, 1);
  assert.deepEqual(output, { server: { status: "stopped", port: 4387 } });
});

test("shutdownServerOnPort ignores unidentified health responders", async () => {
  let shutdowns = 0;
  let kills = 0;

  const output = await shutdownServerOnPort(4387, {
    baseUrl: "http://127.0.0.1:4387",
    currentVersion: "0.1.4",
    fetchHealth: async () => ({ ok: true }),
    requestShutdown: async () => {
      shutdowns += 1;
    },
    waitForPortFree: async () => false,
    killProcessOnPort: () => {
      kills += 1;
    },
    processMatchesInteractiveUi: () => false,
  });

  assert.equal(shutdowns, 0);
  assert.equal(kills, 0);
  assert.deepEqual(output, { server: { status: "not-interactive-ui", port: 4387 } });
});

test("open can resume a session without opening another browser window", () => {
  assert.equal(shouldOpenBrowser(["--no-open", "artifact.html"], {}), false);
  assert.equal(shouldOpenBrowser(["artifact.html", "--no-open"], {}), false);
  assert.equal(shouldOpenBrowser(["artifact.html"], { INTERACTIVE_UI_NO_OPEN: "1" }), false);
  assert.equal(shouldOpenBrowser(["artifact.html"], {}), true);
  assert.match(getCommandHelp("open"), /--no-open/);
  assert.match(getCommandHelp("open"), /--reopen/);
  assert.equal(getCommandHelp("playbook"), null);
  assert.equal(getCommandHelp("design"), null);
});

test("polling a file without an active session tells the agent to open it first", () => {
  assert.throws(
    () => createPollOutput({ file: "/tmp/report.html", response: { status: "missing" } }),
    (error) => {
      assert.ok(error instanceof AxiError);
      assert.equal(error.code, "NOT_FOUND");
      assert.match(error.message, /No active review session for this URL/);
      assert.ok(error.suggestions.some((item) => item.includes("interactive-ui /tmp/report.html")));
      return true;
    },
  );
});

test("network fetch failures become structured interactive-ui server errors", async () => {
  await assert.rejects(
    () => fetchJson("http://127.0.0.1:1/api/poll"),
    (error) => {
      assert.ok(error instanceof AxiError);
      assert.equal(error.code, "SERVER_ERROR");
      assert.match(error.message, /interactive-ui server connection failed/);
      assert.ok(error.suggestions.some((item) => item.includes("interactive-ui server --verbose")));
      return true;
    },
  );
});

test("fetchJson retries transient connection failures", async () => {
  let requests = 0;
  const server = createServer((req, res) => {
    requests += 1;
    if (requests === 1) {
      req.socket.destroy();
      return;
    }

    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "waiting" }));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("test server did not bind to a TCP port");
    const port = address.port;
    const result = await fetchJson(`http://127.0.0.1:${port}/api/poll`, { retries: 1, retryDelayMs: 1 });

    assert.deepEqual(result, { status: "waiting" });
    assert.equal(requests, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("fetchJson reports interrupted response body failures without retrying", async () => {
  let requests = 0;
  const server = createServer((req, res) => {
    requests += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("test server did not bind to a TCP port");
    const port = address.port;

    await assert.rejects(
      () => fetchJson(`http://127.0.0.1:${port}/api/poll`, { retries: 1, retryDelayMs: 1 }),
      (error) => {
        assert.ok(error instanceof AxiError);
        assert.equal(error.code, "SERVER_ERROR");
        assert.match(error.message, /interactive-ui poll response was interrupted/);
        return true;
      },
    );
    assert.equal(requests, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("stop command shuts down the running server on the configured port", async () => {
  const dir = await mkdtemp(`${os.tmpdir()}/interactive-ui-stop-test-`);
  const server = await serve({ port: 0, stateFile: `${dir}/state.json`, version: "9.9.9-test" });
  try {
    const output = await stopCommand(["--port", String(server.port)]);
    assert.deepEqual(output, { server: { status: "stopped", port: server.port } });
    await server.done;
    await assert.rejects(() => fetch(`http://127.0.0.1:${server.port}/health`), /fetch failed|ECONNREFUSED/);
  } finally {
    await server.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test("stop command reports when no server is running", async () => {
  const dir = await mkdtemp(`${os.tmpdir()}/interactive-ui-stop-test-`);
  try {
    // Bind then release a port so we know nothing is listening on it.
    const probe = await serve({ port: 0, stateFile: `${dir}/state.json` });
    const freePort = probe.port;
    await probe.close();

    const output = await stopCommand(["--port", String(freePort)]);
    assert.deepEqual(output, { server: { status: "not-running", port: freePort } });
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});
