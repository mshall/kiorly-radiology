/* Kiorly Passport sign-in for the Kiorly staff web apps (Radiology, Dental): OIDC authorization code with PKCE (S256), run in the browser.
   The code is exchanged and the ID token verified by the product API, never here. Shared file: keep the copies in both apps identical. */
(function () {
  var KEY = "kiorly_pkce";
  function b64url(bytes) { var s = ""; for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
  function rand(n) { var a = new Uint8Array(n); crypto.getRandomValues(a); return b64url(a); }
  function redirectUri() { return location.origin + location.pathname; }
  function store(v) { try { v ? sessionStorage.setItem(KEY, JSON.stringify(v)) : sessionStorage.removeItem(KEY); } catch (e) { /* storage blocked: sign-in cannot finish */ } }
  function load() { try { return JSON.parse(sessionStorage.getItem(KEY) || "null"); } catch (e) { return null; } }

  /** Sends the browser to Passport. cfg is passport from GET /v1/auth/config (enabled, clientId, authorizationEndpoint). */
  async function start(cfg, opts) {
    if (!cfg || !cfg.enabled || !cfg.authorizationEndpoint || !window.crypto || !crypto.subtle) throw new Error("PASSPORT_UNAVAILABLE");
    var verifier = rand(32), state = rand(16), nonce = rand(16);
    var digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    store({ verifier: verifier, state: state, nonce: nonce, redirectUri: redirectUri(), at: Date.now() });
    var u = new URL(cfg.authorizationEndpoint);
    var q = { client_id: cfg.clientId, redirect_uri: redirectUri(), response_type: "code", scope: "openid profile phone kx_org", /* kx_org: the person's Passport organisations with their product types (hints only; staff links decide access) */ code_challenge: b64url(digest), code_challenge_method: "S256", state: state, nonce: nonce };
    if (opts && opts.lang) q.ui_locales = opts.lang;
    Object.keys(q).forEach(function (k) { u.searchParams.set(k, q[k]); });
    location.assign(u.toString());
  }

  /** On return from Passport: null when this is not a return; otherwise { exchange } for POST /v1/auth/passport, or { error }. The URL is cleaned either way. */
  function pending() {
    var p = new URLSearchParams(location.search);
    if (!p.has("code") && !p.has("error")) return null;
    var saved = load(); store(null);
    history.replaceState(null, "", location.pathname + location.hash);
    if (p.get("error")) return { error: p.get("error") === "access_denied" ? "CANCELLED" : "PASSPORT_ERROR" };
    if (!saved || saved.state !== p.get("state") || Date.now() - saved.at > 600000) return { error: "STATE_MISMATCH" };
    return { exchange: { code: p.get("code"), codeVerifier: saved.verifier, redirectUri: saved.redirectUri, nonce: saved.nonce } };
  }
  window.kiorlyPassport = { start: start, pending: pending };
})();
