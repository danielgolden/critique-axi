import assert from "node:assert/strict";
import test from "node:test";

import { canonicalTarget } from "../src/target-url.js";

test("canonicalTarget accepts a full http URL", () => {
  const { origin, entryPath } = canonicalTarget("http://localhost:3000");
  assert.equal(origin, "http://localhost:3000");
  assert.equal(entryPath, "/");
});

test("canonicalTarget accepts a full https URL and keeps a path", () => {
  const { origin, entryPath } = canonicalTarget("https://localhost:3000/settings");
  assert.equal(origin, "https://localhost:3000");
  assert.equal(entryPath, "/settings");
});

test("canonicalTarget accepts a bare host:port", () => {
  const { origin, entryPath } = canonicalTarget("localhost:3000");
  assert.equal(origin, "http://localhost:3000");
  assert.equal(entryPath, "/");
});

test("canonicalTarget accepts a bare :port and assumes 127.0.0.1", () => {
  const { origin } = canonicalTarget(":5173");
  assert.equal(origin, "http://127.0.0.1:5173");
});

test("canonicalTarget lowercases the hostname", () => {
  const { origin } = canonicalTarget("http://LocalHost:3000");
  assert.equal(origin, "http://localhost:3000");
});

test("canonicalTarget strips a trailing hash", () => {
  const { entryPath } = canonicalTarget("http://localhost:3000/app#section");
  assert.equal(entryPath, "/app");
});

test("canonicalTarget keeps a trailing slash as the root path", () => {
  const { entryPath } = canonicalTarget("http://localhost:3000/");
  assert.equal(entryPath, "/");
});

test("canonicalTarget keeps the query string in entryPath", () => {
  const { entryPath } = canonicalTarget("http://localhost:3000/page?tab=2");
  assert.equal(entryPath, "/page?tab=2");
});

test("canonicalTarget rejects a bare hostname with no scheme and no port", () => {
  assert.throws(() => canonicalTarget("localhost"));
});

test("canonicalTarget rejects a file path", () => {
  assert.throws(() => canonicalTarget("./plan.html"));
  assert.throws(() => canonicalTarget("/Users/me/plan.html"));
});

test("canonicalTarget rejects an unsupported scheme", () => {
  assert.throws(() => canonicalTarget("ftp://localhost:21"));
});

test("canonicalTarget rejects an empty input", () => {
  assert.throws(() => canonicalTarget(""));
  assert.throws(() => canonicalTarget("   "));
});

test("origin identity is stable across different paths on the same origin", () => {
  const a = canonicalTarget("localhost:3000");
  const b = canonicalTarget("localhost:3000/settings");
  const c = canonicalTarget("http://localhost:3000/other?x=1");
  assert.equal(a.origin, b.origin);
  assert.equal(b.origin, c.origin);
});
