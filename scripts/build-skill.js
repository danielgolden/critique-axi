// Generates skills/interactive-ui/SKILL.md from the shared no-args home output so the
// installable skill never drifts from what `interactive-ui` (and the SessionStart hook) print.
//
//   node scripts/build-skill.js          # write the file
//   node scripts/build-skill.js --check  # fail (exit 1) if the committed file is stale
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { createSkillMarkdown } from "../src/skill.js";

const target = new URL("../skills/interactive-ui/SKILL.md", import.meta.url);
const expected = createSkillMarkdown();
const check = process.argv.includes("--check");

if (check) {
  let actual = null;
  try {
    actual = await readFile(target, "utf8");
  } catch {
    // missing file falls through to the mismatch branch below
  }
  if (actual !== expected) {
    console.error(
      "skills/interactive-ui/SKILL.md is out of date. Run `node scripts/build-skill.js` and commit the result.",
    );
    process.exit(1);
  }
  console.log("skills/interactive-ui/SKILL.md is up to date.");
} else {
  await mkdir(new URL("../skills/interactive-ui/", import.meta.url), { recursive: true });
  await writeFile(target, expected);
  console.log(`Wrote ${fileURLToPath(target)}`);
}
