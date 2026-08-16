// Builds the SDK <script> src that gets injected into every proxied HTML response. It always
// points at the main server's own origin - not the proxied dev-server origin - because that is
// where /sdk.js, the session store, and the artifact-load-token handshake live. A classic
// <script src> loads cross-origin without CORS, so this works even though the injected document
// is served from a different (proxy) origin/port than the one hosting the script.
export function buildSdkScriptSrc(baseUrl, key, artifactRevision, artifactLoadToken) {
  const revisionNumber = Number(artifactRevision);
  const revision = Number.isFinite(revisionNumber) && revisionNumber >= 0 ? Math.trunc(revisionNumber) : null;
  const revisionQuery = revision === null ? "" : `&artifact_revision=${revision}`;
  const token = String(artifactLoadToken || "").slice(0, 200);
  const tokenQuery = token ? `&artifact_load_token=${encodeURIComponent(token)}` : "";
  return `${baseUrl}/sdk.js?key=${encodeURIComponent(key)}${revisionQuery}${tokenQuery}`;
}

export function injectSdkScript(html, scriptSrc) {
  const script = `<script src="${scriptSrc}"></script>`;
  if (/<\/body\s*>/i.test(html)) {
    return html.replace(/<\/body\s*>/i, `${script}</body>`);
  }
  return `${html}\n${script}`;
}
