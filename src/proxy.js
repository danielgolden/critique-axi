import http from "node:http";
import zlib from "node:zlib";

import httpProxy from "http-proxy";

import { injectSdkScript } from "./html-transform.js";

// Response headers a dev server may set for ITSELF that would otherwise break framing the app
// inside the review chrome's sandboxed iframe. Stripped on every response, unconditionally.
const FRAMING_HEADERS_TO_STRIP = ["content-security-policy", "content-security-policy-report-only", "x-frame-options"];

const ALLOWED_PROXY_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function isAllowedProxyHost(hostHeader) {
  const value = String(hostHeader || "");
  const hostname = value.startsWith("[") ? value.slice(0, value.indexOf("]") + 1) : value.split(":")[0];
  return ALLOWED_PROXY_HOSTNAMES.has(hostname.toLowerCase());
}

function escapeHtmlText(value) {
  return String(value).replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char],
  );
}

function sendUnreachablePage(res, targetOrigin) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const html = `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="refresh" content="2">
<title>interactive-ui</title>
<body style="font-family:system-ui,sans-serif;padding:2rem;color:#1a1a1a;background:#fff">
<h1 style="font-size:1.1rem">Can't reach ${escapeHtmlText(targetOrigin)}</h1>
<p>interactive-ui can't reach your dev server. Is it still running?</p>
<p>Retrying automatically&hellip;</p>
</body>`;
  res.writeHead(502, { "content-type": "text/html; charset=utf-8", "content-length": Buffer.byteLength(html) });
  res.end(html);
}

async function bufferBody(proxyRes) {
  const chunks = [];
  for await (const chunk of proxyRes) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function decodeBody(body, contentEncoding) {
  const encoding = String(contentEncoding || "").toLowerCase();
  if (encoding === "gzip" || encoding === "x-gzip") return zlib.gunzipSync(body);
  if (encoding === "br") return zlib.brotliDecompressSync(body);
  if (encoding === "deflate") return zlib.inflateSync(body);
  return body;
}

async function handleProxyResponse(proxyRes, res, { key, getSdkScriptSrc, logEvent }) {
  const headers = { ...proxyRes.headers };
  for (const name of FRAMING_HEADERS_TO_STRIP) delete headers[name];

  const contentType = String(proxyRes.headers["content-type"] || "");
  const isHtml = /text\/html/i.test(contentType);
  if (!isHtml) {
    res.writeHead(proxyRes.statusCode || 200, headers);
    proxyRes.pipe(res);
    return;
  }

  let body;
  try {
    body = decodeBody(await bufferBody(proxyRes), proxyRes.headers["content-encoding"]);
  } catch (error) {
    logEvent?.(`proxy html decode failed key=${key} message=${error instanceof Error ? error.message : String(error)}`);
    delete headers["content-encoding"];
    res.writeHead(proxyRes.statusCode || 200, headers);
    res.end();
    return;
  }

  const html = body.toString("utf8");
  let scriptSrc = null;
  try {
    if (typeof getSdkScriptSrc === "function") scriptSrc = getSdkScriptSrc(key);
  } catch {
    // Treat a lookup failure as "no session to inject for" - serve the page unmodified.
  }
  const finalHtml = scriptSrc ? injectSdkScript(html, scriptSrc) : html;

  delete headers["content-encoding"];
  // The body is now fully buffered and re-served with an exact content-length, so any
  // upstream transfer-encoding (chunked) framing would conflict with it - Node's HTTP parser
  // (correctly) rejects a response carrying both.
  delete headers["transfer-encoding"];
  headers["content-length"] = Buffer.byteLength(finalHtml);
  res.writeHead(proxyRes.statusCode || 200, headers);
  res.end(finalHtml);
}

/**
 * One dedicated loopback HTTP listener per review session, reverse-proxying a dev server so it
 * can be framed and annotated without any change to the app itself. A dedicated ephemeral port
 * (not a path prefix under the main server) is load-bearing: dev servers use absolute root paths
 * (`/@vite/client`, `/_next/*`) that a path-prefixed proxy can't serve without rewriting every
 * HTML/JS/sourcemap reference, and giving the app its own real origin is what lets the review
 * iframe's sandbox later grant `allow-same-origin` without also granting the chrome's origin.
 *
 * @param {{
 *   key: string,
 *   targetOrigin: string,
 *   getSdkScriptSrc?: (key: string) => (string|null),
 *   host?: string,
 *   logEvent?: ((line: string) => void) | null,
 * }} options
 * @returns {Promise<{ port: number, close: () => Promise<void> }>}
 */
export function createSessionProxy({ key, targetOrigin, getSdkScriptSrc, host = "127.0.0.1", logEvent = null }) {
  const proxy = httpProxy.createProxyServer({});

  proxy.on("error", (error, req, res) => {
    logEvent?.(`proxy error key=${key} message=${error instanceof Error ? error.message : String(error)}`);
    if (!res) return;
    // `res` is an http.ServerResponse for a `proxy.web` failure, or a raw net.Socket for a
    // `proxy.ws` failure - `in` (unlike a `typeof res.writeHead` read) narrows the union without
    // TS complaining that `writeHead` doesn't exist on Socket.
    if ("writeHead" in res) {
      sendUnreachablePage(res, targetOrigin);
    } else if ("destroy" in res) {
      res.destroy();
    }
  });

  proxy.on("proxyRes", (proxyRes, req, res) => {
    handleProxyResponse(proxyRes, res, { key, getSdkScriptSrc, logEvent }).catch((error) => {
      logEvent?.(
        `proxy response handling failed key=${key} message=${error instanceof Error ? error.message : String(error)}`,
      );
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
  });

  const server = http.createServer((req, res) => {
    if (!isAllowedProxyHost(req.headers.host)) {
      res.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ error: "forbidden host" }));
      return;
    }
    proxy.web(req, res, { target: targetOrigin, changeOrigin: true, selfHandleResponse: true });
  });

  server.on("upgrade", (req, socket, head) => {
    if (!isAllowedProxyHost(req.headers.host)) {
      socket.destroy();
      return;
    }
    proxy.ws(req, socket, head, { target: targetOrigin });
  });

  server.on("clientError", (error, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => {
      server.off("error", reject);
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        port,
        close: () =>
          new Promise((resolveClose) => {
            proxy.close();
            server.close(() => resolveClose());
            if (typeof server.closeAllConnections === "function") server.closeAllConnections();
          }),
      });
    });
  });
}
