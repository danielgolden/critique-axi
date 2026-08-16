import assert from "node:assert/strict";
import test from "node:test";

import { buildSdkScriptSrc, injectSdkScript } from "../src/html-transform.js";

test("buildSdkScriptSrc points at the main server origin, not the proxied one", () => {
  const src = buildSdkScriptSrc("http://127.0.0.1:4388", "abc123");
  assert.equal(src, "http://127.0.0.1:4388/sdk.js?key=abc123");
});

test("buildSdkScriptSrc carries the revision and load token", () => {
  const src = buildSdkScriptSrc("http://127.0.0.1:4388", "abc123", 7, "load token/7");
  assert.equal(src, "http://127.0.0.1:4388/sdk.js?key=abc123&artifact_revision=7&artifact_load_token=load%20token%2F7");
});

test("injects the SDK script before the closing body tag", () => {
  const html = "<!doctype html><html><body><h1>Hi</h1></body></html>";
  const result = injectSdkScript(html, "http://127.0.0.1:4388/sdk.js?key=abc123");

  assert.equal(
    result,
    '<!doctype html><html><body><h1>Hi</h1><script src="http://127.0.0.1:4388/sdk.js?key=abc123"></script></body></html>',
  );
});

test("appends the SDK script when there is no body tag", () => {
  const result = injectSdkScript("<h1>Hi</h1>", "http://127.0.0.1:4388/sdk.js?key=abc123");

  assert.equal(result, '<h1>Hi</h1>\n<script src="http://127.0.0.1:4388/sdk.js?key=abc123"></script>');
});
