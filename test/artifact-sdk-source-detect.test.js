import assert from "node:assert/strict";
import test from "node:test";

import { createSdkJs } from "../src/server.js";

// `detectSource` and `context` are nested inside `createArtifactSdk`'s own closure (they need
// `document`/`Element`, which only exist inside the sandboxed artifact iframe), so - like the
// rest of this file's siblings - real behavior can only be exercised in a real browser (the
// opt-in `.browser.test.js` suites). These pin the logic and wiring in the serialized bundle.
const sdk = createSdkJs("0123456789abcdef");

test("the SDK bundle looks up a React fiber on the annotated element", () => {
  assert.match(sdk, /function detectSource/);
  assert.match(sdk, /__reactFiber\$/);
  assert.match(sdk, /__reactInternalInstance\$/);
});

test("the SDK bundle reads React <=18 dev _debugSource directly off the fiber", () => {
  assert.match(sdk, /fiber\._debugSource/);
  assert.match(sdk, /debugSource\.fileName/);
  assert.match(sdk, /debugSource\.lineNumber/);
  assert.match(sdk, /debugSource\.columnNumber/);
});

test("the SDK bundle falls back to the owner chain for React 19 dev", () => {
  assert.match(sdk, /_debugOwner/);
  assert.match(sdk, /ownerFiber\.return/);
  assert.match(sdk, /function parseReactDebugStack/);
  assert.match(sdk, /_debugStack/);
});

test("the SDK bundle falls back to a data-source attribute for non-React apps", () => {
  assert.match(sdk, /data-inspector-line/);
  assert.match(sdk, /data-source-loc/);
  assert.match(sdk, /data-loc/);
});

test("detectSource never throws - it degrades to no source field", () => {
  const body = sdk.slice(sdk.indexOf("function detectSource"), sdk.indexOf("function parseReactDebugStack"));
  assert.match(body, /try\s*\{/);
  assert.match(body, /catch\s*\{\s*return null;\s*\}/);
});

test("context() only runs source detection when explicitly asked", () => {
  // snapshot() walks up to SNAPSHOT_NODE_BUDGET nodes and must not pay fiber-walking on every
  // one of them - only the one element the user actually annotated is worth the cost.
  const contextBody = sdk.slice(sdk.indexOf("function context("), sdk.indexOf("function annotationTargetEl"));
  assert.match(contextBody, /if \(opts\.detectSource\)/);
  assert.match(sdk, /context\(target, \{ detectSource: true \}\)/);
  const snapshotBody = sdk.slice(sdk.indexOf("function snapshot("), sdk.indexOf("function reportLocalAssetFailure"));
  assert.match(snapshotBody, /const c = context\(el\);/);
  assert.doesNotMatch(snapshotBody, /detectSource: true/);
});

test("queuePrompt carries the caller's source over the throwaway re-derived context", () => {
  // `context(originElement)` inside queuePrompt runs on document.activeElement/body, not the
  // element that was actually annotated - `options.source` (the real `c.source`) must win.
  assert.match(sdk, /if \(options\.source\) item\.source = options\.source;/);
});
