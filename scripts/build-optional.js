// Runs the dist build only when esbuild can actually execute.
//
// esbuild ships a native binary. On machines with a binary-authorization policy
// (e.g. Santa) that binary may be blocked, which would otherwise make plain
// `pnpm install` (via `prepare`) and `pnpm run check` fail on that machine even
// though the whole dev loop - tests, lint, typecheck, and running the CLI from
// `bin/critique-axi.js` - never needs the bundle. The bundle is only required to
// publish or to consume the package as an installed bin, which happens on CI and
// unrestricted machines where esbuild runs normally.
//
// So: probe esbuild; if it runs, do the real strict build; if it can't, warn and
// skip with a success exit so install/dev proceed. `build` and `prepack` stay
// strict (see package.json) so publishing never silently ships a stale bundle.

import * as esbuild from "esbuild";

async function esbuildCanRun() {
  try {
    await esbuild.transform("", { loader: "js" });
    return true;
  } catch {
    return false;
  }
}

if (await esbuildCanRun()) {
  await import("./build.js");
} else {
  console.warn(
    "[critique-axi] esbuild could not execute (likely blocked by a binary-authorization policy such as Santa). " +
      "Skipping the dist build; development from source is unaffected. " +
      "Run `pnpm run build` on a machine where esbuild is permitted to produce a bundle.",
  );
}
