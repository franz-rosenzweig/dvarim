// Letting an app such as Claude in, the way MCP connectors sign in: OAuth 2.1
// with PKCE, the app naming itself by a Client ID Metadata Document, and the
// person saying yes on a page of this server's own, with their password
// (docs/claude.md).
//
// What it is:
//   - the discovery documents (RFC 9728 for /mcp, RFC 8414 for this server as
//     its own authorization server)
//   - GET/POST /oauth/authorize: the page that asks, and the answer
//   - POST /oauth/token: a code, or a refresh token, for an access token
//   - access tokens: short-lived and signed, naming the connection they
//     belong to, so removing the connection in Settings → Sync stops them at
//     once
//
// What it refuses, on purpose:
//   - an app named by anything but an https URL on a host the owner allows
//     (DVARIM_CONNECTOR_CLIENTS, claude.ai and claude.com unless told), so
//     this server never fetches an address a stranger chose
//   - a redirect the app's own document does not list, and one that is not on
//     the app's own site or this computer (loopback, any port, for a native
//     app such as Claude Code)
//   - a code used twice, or after ten minutes, or without its PKCE verifier
//   - a refresh token used twice: each refresh hands out the next one
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { b64, unb64 } from './auth.js';

export const SCOPE = 'todos';
export const ACCESS_SECONDS = 3600;
const CODE_SECONDS = 600;
const CLIENT_CACHE_MS = 10 * 60 * 1000;
const CLIENT_MAX_BYTES = 16 * 1024;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

const now = () => Date.now() / 1000;
const sha256b64 = (s) => createHash('sha256').update(s).digest('base64url');
const esc = (s) => String(s).replace(/[&<>"']/gu, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Is `uri` one of the app's own, as its document lists them? Loopback ones
 *  match on any port (RFC 8252 7.3), localhost included, since Claude Code
 *  names it. Anything else must be listed exactly, and on the app's own site. */
export function redirectAllowed(uri, doc, clientId) {
  let u;
  try { u = new URL(uri); } catch { return false; }
  if (u.hash) return false;
  const listed = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.map(String) : [];
  if (u.protocol === 'http:' && LOOPBACK.has(u.hostname.toLowerCase())) {
    return listed.some((l) => {
      try {
        const w = new URL(l);
        return w.protocol === 'http:' && w.hostname.toLowerCase() === u.hostname.toLowerCase()
          && w.pathname === u.pathname && w.search === u.search;
      } catch { return false; }
    });
  }
  if (u.protocol !== 'https:') return false;
  if (u.origin !== new URL(clientId).origin) return false;
  return listed.includes(uri);
}

export class OAuth {
  /**
   * @param {object} o
   * @param {import('./auth.js').Auth} o.auth
   * @param {(name: string, password: string) => (string|null|undefined)} o.signIn  whose password it is: null the owner, a key a person, undefined nobody
   * @param {() => boolean} o.hasPeople  whether to ask for a name too
   * @param {string[]} [o.clientHosts]  hosts an app's client_id may be on
   * @param {(url: string) => Promise<object>} [o.fetchClient]  tests: the document an app's URL serves
   * @param {import('./auth.js').Throttle} o.throttle
   */
  constructor({ auth, signIn, hasPeople, clientHosts, fetchClient, throttle }) {
    this.auth = auth;
    this.signIn = signIn;
    this.hasPeople = hasPeople;
    this.clientHosts = new Set((clientHosts && clientHosts.length ? clientHosts : ['claude.ai', 'claude.com']).map((h) => h.toLowerCase()));
    this.fetchClient = fetchClient || ((url) => this.fetchDocument(url));
    this.throttle = throttle;
    this.codes = new Map();          // in memory: a restart in the middle of signing in means signing in again
    this.clients = new Map();        // client_id → { doc, at }
  }

  // ---- discovery

  resourceMetadata(base) {
    return {
      resource: `${base}/mcp`,
      authorization_servers: [base],
      scopes_supported: [SCOPE],
      bearer_methods_supported: ['header'],
      resource_name: 'Dvarim',
    };
  }

  serverMetadata(base) {
    return {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      scopes_supported: [SCOPE],
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    };
  }

  /** The 401 that starts signing in: where to read about this resource. */
  challenge(base) {
    return `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp", scope="${SCOPE}"`;
  }

  // ---- the app

  async fetchDocument(url) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 5000);
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' }, redirect: 'error', signal: ctl.signal });
      if (!res.ok) throw new Error(`${url} answered ${res.status}`);
      const text = await res.text();
      if (text.length > CLIENT_MAX_BYTES) throw new Error(`${url} is too long to be a client document`);
      return JSON.parse(text);
    } finally {
      clearTimeout(timer);
    }
  }

  /** The app's document, checked: {doc, host}. Throws with a sentence to show. */
  async client(clientId) {
    let u;
    try { u = new URL(String(clientId || '')); } catch { throw new Error('the app did not say who it is'); }
    if (u.protocol !== 'https:' || u.username || u.password || u.hash || u.port) throw new Error('the app named itself in a way this server does not accept');
    const host = u.hostname.toLowerCase();
    if (!this.clientHosts.has(host)) throw new Error(`${host} is not one of the apps this server lets in (DVARIM_CONNECTOR_CLIENTS)`);
    const hit = this.clients.get(u.href);
    if (hit && Date.now() - hit.at < CLIENT_CACHE_MS) return { doc: hit.doc, host };
    let doc;
    try { doc = await this.fetchClient(u.href); } catch (e) { throw new Error(`could not read what ${host} says about itself: ${e.message}`); }
    if (!doc || typeof doc !== 'object' || doc.client_id !== u.href) throw new Error(`${host} described a different app`);
    if (doc.token_endpoint_auth_method && doc.token_endpoint_auth_method !== 'none') throw new Error('the app wants to sign in with a secret, which this server does not offer');
    this.clients.set(u.href, { doc, at: Date.now() });
    return { doc, host };
  }

  // ---- the page that asks

  /** Everything the request asks, checked. {ok:true, ...} or {ok:false, status, error, redirect?}. */
  async check(params, base) {
    const p = (k) => (params.get(k) ?? '').toString();
    let app;
    try { app = await this.client(p('client_id')); } catch (e) { return { ok: false, status: 400, error: e.message }; }
    const redirect = p('redirect_uri');
    if (!redirectAllowed(redirect, app.doc, p('client_id'))) return { ok: false, status: 400, error: 'the app asked to be sent somewhere it does not list as its own' };
    const back = (error) => ({ ok: false, status: 302, redirect: withQuery(redirect, { error, state: params.get('state'), iss: base }) });
    if (p('response_type') !== 'code') return back('unsupported_response_type');
    if (!/^[A-Za-z0-9._~-]{43,128}$/u.test(p('code_challenge')) || p('code_challenge_method') !== 'S256') return back('invalid_request');
    const resource = p('resource');
    if (resource && resource.replace(/\/$/u, '') !== `${base}/mcp`) return back('invalid_target');
    const scopes = p('scope').split(/\s+/u).filter(Boolean);
    if (scopes.some((s) => s !== SCOPE && s !== 'offline_access')) return back('invalid_scope');
    return {
      ok: true, app, clientId: p('client_id'), redirect, state: params.get('state'),
      challenge: p('code_challenge'), resource: `${base}/mcp`,
    };
  }

  page(req, base, error = '') {
    const app = req.app;
    const name = String(app.doc.client_name || app.host).slice(0, 60);
    const back = new URL(req.redirect);
    const where = LOOPBACK.has(back.hostname) ? 'this computer' : back.host;
    const hidden = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'resource', 'scope']
      .map((k) => (req.params.get(k) === null ? '' : `<input type="hidden" name="${k}" value="${esc(req.params.get(k))}">`)).join('');
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect ${esc(name)} to Dvarim</title>
<style>
 body{font:16px/1.45 system-ui,-apple-system,sans-serif;max-width:26rem;margin:3rem auto;padding:0 1.2rem;color:#2b2a27;background:#f7f4ee}
 h1{font-size:1.3rem;margin:0 0 .6rem} p{margin:.5rem 0} .who{color:#6b675f;font-size:.92rem}
 label{display:block;margin:.9rem 0 .25rem;font-weight:600} input[type=password],input[type=text]{width:100%;box-sizing:border-box;padding:.55rem;border:1px solid #c9c3b8;border-radius:6px;font:inherit}
 .row{display:flex;gap:.6rem;margin-top:1.2rem} button{flex:1;padding:.6rem;border-radius:6px;border:1px solid #6d8a6a;font:inherit;cursor:pointer}
 .allow{background:#6d8a6a;color:#fff} .deny{background:transparent;color:#2b2a27;border-color:#c9c3b8} .err{color:#a33a2a}
 @media (prefers-color-scheme:dark){body{background:#1f1e1c;color:#ece8e1}.who{color:#a9a399}.deny{color:#ece8e1}}
</style></head><body>
<h1>Connect ${esc(name)} to Dvarim?</h1>
<p>${esc(name)} would be able to read your to-dos, projects and areas, and add, change, move and complete to-dos.</p>
<p class="who">Asked by ${esc(app.host)}, which sends you back to ${esc(where)}. You can remove it later in Settings → Sync.</p>
${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post" action="/oauth/authorize">${hidden}
${this.hasPeople() ? '<label for="name">Name</label><input id="name" name="name" type="text" autocomplete="username" placeholder="Leave empty if this is your server">' : ''}
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" autofocus>
<div class="row"><button class="deny" name="decision" value="deny" formnovalidate>Cancel</button><button class="allow" name="decision" value="allow">Allow</button></div>
</form></body></html>`;
  }

  /** The person's answer: where to send the browser, or the page again. */
  answer(req, form, base, key) {
    if (form.get('decision') !== 'allow') return { redirect: withQuery(req.redirect, { error: 'access_denied', state: req.state, iss: base }) };
    const wait = this.throttle.retryAfter(key);
    if (wait > 0) return { page: this.page(req, base, `Too many tries. Try again in ${Math.floor(wait) + 1} seconds.`), status: 429 };
    const who = this.signIn(String(form.get('name') || ''), String(form.get('password') || ''));
    if (who === undefined) {
      this.throttle.recordFailure(key);
      return { page: this.page(req, base, 'That password is not right.'), status: 401 };
    }
    this.throttle.clear(key);
    const code = b64(randomBytes(32));
    this.sweep();
    this.codes.set(code, {
      who, clientId: req.clientId, label: req.app.host === 'claude.ai' || req.app.host === 'claude.com' ? (req.app.doc.client_name || 'Claude') : req.app.host,
      redirect: req.redirect, challenge: req.challenge, resource: req.resource, exp: now() + CODE_SECONDS,
    });
    return { redirect: withQuery(req.redirect, { code, state: req.state, iss: base }) };
  }

  sweep() {
    const t = now();
    for (const [k, v] of this.codes) if (v.exp <= t) this.codes.delete(k);
  }

  // ---- the token endpoint

  /** {status, body} for a form posted to /oauth/token. */
  token(form, base) {
    const fail = (error, description, status = 400) => ({ status, body: { error, error_description: description } });
    const grantType = form.get('grant_type');
    if (grantType === 'authorization_code') {
      const code = String(form.get('code') || '');
      const c = this.codes.get(code);
      this.codes.delete(code);                       // once, whatever happens next
      if (!c || c.exp <= now()) return fail('invalid_grant', 'that code is used up or too old');
      if (form.get('client_id') !== c.clientId) return fail('invalid_grant', 'that code was given to another app');
      if (form.get('redirect_uri') !== c.redirect) return fail('invalid_grant', 'the redirect does not match');
      const resource = form.get('resource');
      if (resource && resource.replace(/\/$/u, '') !== c.resource) return fail('invalid_target', 'that code is for another resource');
      const verifier = String(form.get('code_verifier') || '');
      if (!/^[A-Za-z0-9._~-]{43,128}$/u.test(verifier) || !safeEqual(sha256b64(verifier), c.challenge)) return fail('invalid_grant', 'the PKCE verifier does not match');
      let g;
      try { g = this.auth.addGrant(c.who, { client: c.clientId, label: c.label }); } catch { return fail('invalid_grant', 'that account is gone'); }
      return { status: 200, body: this.issue(c.who, g.id, g.refresh, base) };
    }
    if (grantType === 'refresh_token') {
      const hit = this.auth.rotateRefresh(String(form.get('refresh_token') || ''));
      if (!hit) return fail('invalid_grant', 'that refresh token is used up, or the connection was removed');
      if (form.get('client_id') && form.get('client_id') !== hit.grant.client) return fail('invalid_grant', 'that refresh token belongs to another app');
      return { status: 200, body: this.issue(hit.who, hit.id, hit.refresh, base) };
    }
    return fail('unsupported_grant_type', 'only authorization_code and refresh_token');
  }

  issue(who, id, refresh, base) {
    const exp = Math.floor(now()) + ACCESS_SECONDS;
    const payload = { g: id, aud: `${base}/mcp`, exp, ...(who === null ? {} : { w: who }) };
    const raw = Buffer.from(JSON.stringify(payload));
    const sig = createHmac('sha256', this.key()).update(raw).digest();
    return { access_token: `dva_${b64(raw)}.${b64(sig)}`, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: SCOPE };
  }

  key() {
    // its own key, from the session secret: rotating that signs connectors out too
    return createHmac('sha256', unb64(this.auth.data.secret)).update('dvarim connector access tokens').digest();
  }

  /** Whose an access token is (null the owner, a person's key), or undefined. */
  verify(token, base) {
    const m = /^dva_([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/u.exec(String(token || ''));
    if (!m) return undefined;
    try {
      const raw = unb64(m[1]);
      const want = createHmac('sha256', this.key()).update(raw).digest();
      const given = unb64(m[2]);
      if (given.length !== want.length || !timingSafeEqual(given, want)) return undefined;
      const p = JSON.parse(raw.toString('utf8'));
      if (!(Number(p.exp) > now()) || p.aud !== `${base}/mcp`) return undefined;
      const who = p.w === undefined ? null : String(p.w);
      return this.auth.grant(who, String(p.g)) ? who : undefined;
    } catch {
      return undefined;
    }
  }
}

/** Why verify() said no, for the log: never the token itself. */
OAuth.prototype.why = function why(token, base) {
  const m = /^dva_([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/u.exec(String(token || ''));
  if (!m) return 'malformed';
  try {
    const raw = unb64(m[1]);
    const want = createHmac('sha256', this.key()).update(raw).digest();
    const given = unb64(m[2]);
    if (given.length !== want.length || !timingSafeEqual(given, want)) return 'bad signature (signed before the secret changed?)';
    const p = JSON.parse(raw.toString('utf8'));
    if (!(Number(p.exp) > now())) return 'expired';
    if (p.aud !== `${base}/mcp`) return `made for ${p.aud}, but this request is for ${base}/mcp`;
    if (!this.auth.grant(p.w === undefined ? null : String(p.w), String(p.g))) return 'its connection was removed';
    return 'none found';
  } catch {
    return 'unreadable';
  }
};

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

function withQuery(uri, params) {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== '') u.searchParams.set(k, v);
  return u.href;
}
