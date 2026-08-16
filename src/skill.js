import { POLL_SEND_AND_END_RULE, POLL_WAKE_PATH_RULES, createHomeOutput } from "./cli.js";

// Trigger string Claude Code (and other agents) match against to auto-load the skill.
// Kept terse and outcome-focused so it fires on "about to review or annotate an HTML page" intents.
export const SKILL_DESCRIPTION =
  "Open the UI of a running dev server in a browser review surface so the user can annotate elements " +
  "and selected text, queue feedback, and send it back, using the critique-axi CLI. Use when the " +
  "user wants to visually review, annotate, or give feedback on the app you're building together.";

function bullets(items) {
  return items.map((item) => `- ${item}`).join("\n");
}

function skillCommandText(text) {
  return text.replaceAll("`critique-axi", "`npx -y github:danielgolden/critique-axi");
}

// Agent Skills allows only these top-level frontmatter keys; the reference validator
// (skills-ref) rejects anything else outright, and an Agent Plugins client skips a skill
// it cannot validate. Everything else we want to publish has to live under `metadata`.
export const ALLOWED_SKILL_FRONTMATTER_KEYS = Object.freeze([
  "allowed-tools",
  "compatibility",
  "description",
  "license",
  "metadata",
  "name",
]);

/**
 * Render the installable SKILL.md for the critique-axi skill. The body mirrors what
 * `critique-axi` prints with no arguments (minus live session state), while the
 * frontmatter adds discovery metadata for Agent Skills and Hermes Agent.
 *
 * The frontmatter is deliberately plain: block-style YAML only (the reference
 * validator rejects `[a, b]` flow collections) and string-valued `metadata`,
 * which is why the Hermes fields are flattened rather than nested.
 *
 * @returns {string} full SKILL.md contents including YAML frontmatter
 */
export function createSkillMarkdown() {
  const home = createHomeOutput({ bin: "critique-axi", sessions: [], includeSessions: false, agent: "static" });

  return `---
name: critique
description: ${SKILL_DESCRIPTION}
license: MIT
metadata:
  author: Daniel Golden (danielgolden)
  argument-hint: <the running dev server URL>
  hermes-tags: ui, review, feedback, dev-server
  hermes-category: productivity
---

# critique-axi

${skillCommandText(home.description)}

You do not need critique-axi installed globally - invoke it with \`npx -y github:danielgolden/critique-axi <url>\`.
If critique-axi output shows a follow-up command starting with \`critique-axi\`, run it as \`npx -y github:danielgolden/critique-axi ...\` instead.
In restricted subprocess sandboxes, CI, or agent harnesses where \`npx -y\` exits opaquely (for example with status 216), install once from GitHub (\`npm install github:danielgolden/critique-axi\`) and use the installed copy directly: \`node "$(npm root)/critique-axi/dist/cli.mjs" <url>\` for a local install, \`node "$(npm root -g)/critique-axi/dist/cli.mjs" <url>\` for a global install, or the bare \`critique-axi <url>\` bin after installing once.

## Request

$ARGUMENTS

If the request above is non-empty, the user invoked \`/critique\` explicitly - open the dev server URL it names for review, following the workflow below.
If it is empty, infer which dev server URL to review from the conversation.

## When to use

${home.help[home.help.length - 1]}

## Workflow

1. Run \`npx -y github:danielgolden/critique-axi <url>\` (e.g. \`npx -y github:danielgolden/critique-axi http://localhost:3000\`) to open or resume a review session in the browser.
2. Run \`npx -y github:danielgolden/critique-axi poll <url>\` to long-poll for the user's annotations and queued prompts.
   On the first poll, prefer \`--agent-reply "<one-line summary of what to review first>"\` so the conversation panel opens with context.
   The only response that arrives without user action is \`artifact_failures\`, when the review surface itself is unusable.
   The poll stays silent until the user acts - leave it running, never kill it.
${POLL_WAKE_PATH_RULES.map((rule) => `   ${skillCommandText(rule)}`).join("\n")}
3. If poll returns feedback, edit the app's source - whatever file renders the annotated element - and let your dev server's own hot-reload update the view.
4. Apply the feedback, then poll again with \`--agent-reply "<message>"\` to reply in the browser and keep the loop going under the same foreground-or-verified-wake-path rule.
5. Run \`npx -y github:danielgolden/critique-axi end <url>\` when the review is finished.
6. ${POLL_SEND_AND_END_RULE} Deliver any remaining updates directly in this conversation.

## Commands & rules

${bullets(home.help.map(skillCommandText))}
`;
}

/**
 * Parse SKILL.md frontmatter into a normalized model.
 *
 * Deliberately tiny and strict: it accepts only the block-style shapes Agent Skills
 * permits - flat `key: value` entries plus a single level of indented entries under
 * `metadata:` - and reports anything else rather than guessing. That strictness is the
 * point: a shape this parser rejects is a shape the reference validator rejects too.
 *
 * @param {string} markdown full SKILL.md contents
 * @returns {{ frontmatter: Record<string, string | Record<string, string>>, errors: string[] }}
 */
export function parseSkillFrontmatter(markdown) {
  /** @type {Record<string, string | Record<string, string>>} */
  const frontmatter = {};
  const errors = [];

  if (!markdown.startsWith("---\n")) {
    return { frontmatter, errors: ["frontmatter does not open with `---`"] };
  }
  const end = markdown.indexOf("\n---\n", 3);
  if (end < 0) {
    return { frontmatter, errors: ["frontmatter is not closed with `---`"] };
  }

  let parentKey = null;
  for (const line of markdown.slice(4, end + 1).split("\n")) {
    if (line.trim() === "") continue;

    const indented = /^ {2}\S/.test(line);
    if (!indented && /^\s/.test(line)) {
      errors.push(`unsupported indentation: ${line}`);
      continue;
    }

    const separator = line.indexOf(":");
    if (separator < 0) {
      errors.push(`not a \`key: value\` entry: ${line.trim()}`);
      continue;
    }
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();

    if (value.startsWith("[") || value.startsWith("{")) {
      errors.push(`\`${key}\` uses a YAML flow collection, which the reference validator rejects`);
      continue;
    }

    if (indented) {
      if (parentKey === null) {
        errors.push(`\`${key}\` is indented under no parent key`);
        continue;
      }
      if (value === "") {
        errors.push(`\`${parentKey}.${key}\` nests deeper than one level`);
        continue;
      }
      const parent = frontmatter[parentKey];
      if (typeof parent === "object") parent[key] = value;
      continue;
    }

    if (value === "") {
      frontmatter[key] = {};
      parentKey = key;
      continue;
    }
    frontmatter[key] = value;
    parentKey = null;
  }

  return { frontmatter, errors };
}

/**
 * Check a generated SKILL.md against the Agent Skills frontmatter rules that the
 * reference validator enforces. Agent Plugins delegates skill validity wholesale to
 * that spec and silently skips skills that fail it, so this doubles as the plugin's
 * skills-component check.
 *
 * @param {string} markdown full SKILL.md contents
 * @param {{ directoryName?: string }} [options] directory the skill is published under
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateSkillMarkdown(markdown, { directoryName } = {}) {
  const { frontmatter, errors } = parseSkillFrontmatter(markdown);

  for (const key of Object.keys(frontmatter)) {
    if (!ALLOWED_SKILL_FRONTMATTER_KEYS.includes(key)) {
      errors.push(`unexpected frontmatter field \`${key}\`; allowed: ${ALLOWED_SKILL_FRONTMATTER_KEYS.join(", ")}`);
    }
  }

  const name = frontmatter.name;
  if (typeof name !== "string" || name === "") {
    errors.push("`name` is required");
  } else {
    if (name.length > 64) errors.push("`name` exceeds 64 characters");
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
      errors.push("`name` must be lowercase alphanumeric with single separating hyphens");
    }
    if (directoryName !== undefined && name !== directoryName) {
      errors.push(`directory name \`${directoryName}\` must match skill name \`${name}\``);
    }
  }

  const description = frontmatter.description;
  if (typeof description !== "string" || description === "") {
    errors.push("`description` is required");
  } else if (description.length > 1024) {
    errors.push("`description` exceeds 1024 characters");
  }

  const metadata = frontmatter.metadata;
  if (metadata !== undefined) {
    if (typeof metadata !== "object") {
      errors.push("`metadata` must be a map");
    } else {
      for (const [key, value] of Object.entries(metadata)) {
        if (typeof value !== "string" || value === "") {
          errors.push(`\`metadata.${key}\` must be a non-empty string value`);
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}
