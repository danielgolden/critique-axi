import { AxiError } from "axi-sdk-js";

// A session identifies a running dev server by its ORIGIN (scheme + hostname + port), not by a
// specific page on it - `localhost:3000` and `localhost:3000/settings` must resolve to the same
// session, since they are the same app. `entryPath` (path + search, hash dropped) is only where
// the review chrome points the iframe on first load; it plays no part in session identity.
const BARE_PORT_RE = /^:\d+(\/.*)?$/;
const BARE_HOST_PORT_RE = /^[a-z0-9.-]+:\d+(\/.*)?$/i;

export function canonicalTarget(input) {
  const raw = String(input || "").trim();
  if (!raw) {
    throw new AxiError("A URL is required", "VALIDATION_ERROR", [
      "Run `interactive-ui open http://localhost:3000` (or whatever port your dev server uses)",
    ]);
  }
  let candidate = raw;
  if (/^https?:\/\//i.test(candidate)) {
    // already a full URL
  } else if (BARE_PORT_RE.test(candidate)) {
    candidate = `http://127.0.0.1${candidate}`;
  } else if (BARE_HOST_PORT_RE.test(candidate)) {
    candidate = `http://${candidate}`;
  } else {
    throw new AxiError(`Not a URL: ${raw}`, "VALIDATION_ERROR", [
      "Point interactive-ui at your running dev server, e.g. `interactive-ui open http://localhost:3000`",
    ]);
  }
  let url;
  try {
    url = new URL(candidate);
  } catch {
    throw new AxiError(`Not a URL: ${raw}`, "VALIDATION_ERROR", [
      "Point interactive-ui at your running dev server, e.g. `interactive-ui open http://localhost:3000`",
    ]);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new AxiError(`Unsupported URL scheme: ${url.protocol}`, "VALIDATION_ERROR", [
      "interactive-ui only proxies http:// and https:// dev servers",
    ]);
  }
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  const origin = `${url.protocol}//${url.hostname.toLowerCase()}:${port}`;
  const entryPath = `${url.pathname || "/"}${url.search || ""}` || "/";
  return { origin, entryPath };
}
