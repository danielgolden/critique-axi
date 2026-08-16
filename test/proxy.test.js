import assert from "node:assert/strict";
import http from "node:http";
import zlib from "node:zlib";
import test from "node:test";

import { WebSocketServer, WebSocket } from "ws";

import { createSessionProxy } from "../src/proxy.js";

function addressPort(server) {
  const address = server.address();
  return typeof address === "object" && address ? address.port : 0;
}

async function startUpstream(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = addressPort(server);
  return { server, port, origin: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) };
}

async function fetchText(url) {
  const response = await fetch(url);
  return { status: response.status, headers: response.headers, text: await response.text() };
}

test("injects exactly one SDK script into an HTML response", async () => {
  const upstream = await startUpstream((req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><html><body><h1>hi</h1></body></html>");
  });
  const proxy = await createSessionProxy({
    key: "k1",
    targetOrigin: upstream.origin,
    getSdkScriptSrc: () => "http://127.0.0.1:9999/sdk.js?key=k1",
  });
  try {
    const { text } = await fetchText(`http://127.0.0.1:${proxy.port}/`);
    const matches = text.match(/<script src="http:\/\/127\.0\.0\.1:9999\/sdk\.js\?key=k1"><\/script>/g) || [];
    assert.equal(matches.length, 1);
  } finally {
    await proxy.close();
    await upstream.close();
  }
});

test("injects into a gzip-compressed HTML response", async () => {
  const body = "<!doctype html><html><body><h1>gzipped</h1></body></html>";
  const upstream = await startUpstream((req, res) => {
    const gz = zlib.gzipSync(body);
    res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
    res.end(gz);
  });
  const proxy = await createSessionProxy({
    key: "k2",
    targetOrigin: upstream.origin,
    getSdkScriptSrc: () => "http://127.0.0.1:9999/sdk.js?key=k2",
  });
  try {
    const response = await fetch(`http://127.0.0.1:${proxy.port}/`);
    assert.equal(response.headers.get("content-encoding"), null);
    const text = await response.text();
    assert.match(text, /<h1>gzipped<\/h1>/);
    assert.match(text, /<script src="http:\/\/127\.0\.0\.1:9999\/sdk\.js\?key=k2"><\/script>/);
  } finally {
    await proxy.close();
    await upstream.close();
  }
});

test("injects into a brotli-compressed HTML response", async () => {
  const body = "<!doctype html><html><body><h1>brotli</h1></body></html>";
  const upstream = await startUpstream((req, res) => {
    const br = zlib.brotliCompressSync(body);
    res.writeHead(200, { "content-type": "text/html", "content-encoding": "br" });
    res.end(br);
  });
  const proxy = await createSessionProxy({
    key: "k3",
    targetOrigin: upstream.origin,
    getSdkScriptSrc: () => "http://127.0.0.1:9999/sdk.js?key=k3",
  });
  try {
    const response = await fetch(`http://127.0.0.1:${proxy.port}/`);
    const text = await response.text();
    assert.match(text, /<h1>brotli<\/h1>/);
    assert.match(text, /sdk\.js\?key=k3/);
  } finally {
    await proxy.close();
    await upstream.close();
  }
});

test("passes non-HTML responses through untouched and streaming", async () => {
  const bytes = Buffer.from([0, 1, 2, 3, 255, 254, 253, 10, 13, 0]);
  const upstream = await startUpstream((req, res) => {
    res.writeHead(200, { "content-type": "application/octet-stream", "x-custom": "kept" });
    res.end(bytes);
  });
  const proxy = await createSessionProxy({ key: "k4", targetOrigin: upstream.origin, getSdkScriptSrc: () => null });
  try {
    const response = await fetch(`http://127.0.0.1:${proxy.port}/asset.bin`);
    assert.equal(response.headers.get("x-custom"), "kept");
    const buf = Buffer.from(await response.arrayBuffer());
    assert.deepEqual(buf, bytes);
  } finally {
    await proxy.close();
    await upstream.close();
  }
});

test("strips CSP and X-Frame-Options headers from every response", async () => {
  const upstream = await startUpstream((req, res) => {
    res.writeHead(200, {
      "content-type": "text/html",
      "content-security-policy": "default-src 'self'",
      "content-security-policy-report-only": "default-src 'self'",
      "x-frame-options": "DENY",
    });
    res.end("<!doctype html><body>hi</body>");
  });
  const proxy = await createSessionProxy({ key: "k5", targetOrigin: upstream.origin, getSdkScriptSrc: () => null });
  try {
    const response = await fetch(`http://127.0.0.1:${proxy.port}/`);
    assert.equal(response.headers.get("content-security-policy"), null);
    assert.equal(response.headers.get("content-security-policy-report-only"), null);
    assert.equal(response.headers.get("x-frame-options"), null);
  } finally {
    await proxy.close();
    await upstream.close();
  }
});

test("returns a retrying 502 page when the upstream is unreachable", async () => {
  // Nothing listens on this port - bind-and-close to get a plausibly-free one back.
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", () => resolve()));
  const deadPort = addressPort(probe);
  await new Promise((resolve) => probe.close(() => resolve()));

  const proxy = await createSessionProxy({
    key: "k6",
    targetOrigin: `http://127.0.0.1:${deadPort}`,
    getSdkScriptSrc: () => null,
  });
  try {
    const response = await fetch(`http://127.0.0.1:${proxy.port}/`);
    assert.equal(response.status, 502);
    const text = await response.text();
    assert.match(text, /can't reach/i);
    assert.match(text, /<meta http-equiv="refresh"/);
  } finally {
    await proxy.close();
  }
});

test("proxies a WebSocket upgrade for HMR-style connections", async () => {
  const upstreamHttp = http.createServer();
  const wss = new WebSocketServer({ server: upstreamHttp });
  wss.on("connection", (ws) => {
    ws.on("message", (data) => ws.send(`echo:${data}`));
  });
  await new Promise((resolve) => upstreamHttp.listen(0, "127.0.0.1", () => resolve()));
  const upstreamPort = addressPort(upstreamHttp);

  const proxy = await createSessionProxy({
    key: "k7",
    targetOrigin: `http://127.0.0.1:${upstreamPort}`,
    getSdkScriptSrc: () => null,
  });
  try {
    const client = new WebSocket(`ws://127.0.0.1:${proxy.port}/ws`);
    const reply = await new Promise((resolve, reject) => {
      client.on("open", () => client.send("hello"));
      client.on("message", (data) => resolve(String(data)));
      client.on("error", reject);
    });
    assert.equal(reply, "echo:hello");
    client.close();
  } finally {
    await proxy.close();
    await new Promise((resolve) => wss.close(resolve));
    await new Promise((resolve) => upstreamHttp.close(resolve));
  }
});

test("rejects requests carrying a non-loopback Host header", async () => {
  // fetch() forbids setting Host explicitly (it's a forbidden header per the Fetch spec), so a
  // raw http.request is used here to actually exercise a spoofed Host.
  const upstream = await startUpstream((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("should not be reached");
  });
  const proxy = await createSessionProxy({ key: "k8", targetOrigin: upstream.origin, getSdkScriptSrc: () => null });
  try {
    const status = await new Promise((resolve, reject) => {
      const req = http.request(
        { host: "127.0.0.1", port: proxy.port, path: "/", headers: { host: "evil.example.com" } },
        (res) => resolve(res.statusCode),
      );
      req.on("error", reject);
      req.end();
    });
    assert.equal(status, 403);
  } finally {
    await proxy.close();
    await upstream.close();
  }
});
