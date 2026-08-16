import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { isVersionOnlyArgv, VERSION } from "../src/cli.js";

const execFileAsync = promisify(execFile);
const BIN = fileURLToPath(new URL("../bin/interactive-ui.js", import.meta.url));

// A regression to the pre-fast-path behavior costs process startup plus state-dir
// creation. This budget sits far below that and far above what the fast path needs.
const VERSION_BUDGET_MS = 500;

test("isVersionOnlyArgv matches exactly the SDK's version-flag shapes", () => {
  for (const flag of ["--version", "-v", "-V"]) {
    assert.equal(isVersionOnlyArgv([flag]), true);
  }
  for (const argv of [[], ["--help"], ["open"], ["--version", "extra"], ["open", "--version"]]) {
    assert.equal(isVersionOnlyArgv(argv), false);
  }
});

test("--version prints the version fast and skips state-dir init", async (t) => {
  const stateParent = await mkdtemp(path.join(tmpdir(), "interactive-ui-version-"));
  const stateDir = path.join(stateParent, "state");
  t.after(async () => {
    await rm(stateParent, { recursive: true, force: true });
  });

  const env = {
    ...process.env,
    INTERACTIVE_UI_STATE_DIR: stateDir,
  };

  for (const flag of ["--version", "-v", "-V"]) {
    const startedAt = process.hrtime.bigint();
    const { stdout } = await execFileAsync(process.execPath, [BIN, flag], { env });
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;

    assert.equal(stdout, `${VERSION}\n`);
    assert.ok(
      elapsedMs < VERSION_BUDGET_MS,
      `\`${flag}\` took ${Math.round(elapsedMs)}ms, over the ${VERSION_BUDGET_MS}ms budget`,
    );
  }

  // The heavy init is provably skipped: the state directory was never created.
  assert.equal(existsSync(stateDir), false);
});
