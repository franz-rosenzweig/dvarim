// /mcp and the OAuth that lets Claude in (src/mcp.js, src/oauth.js): signing
// in the way Claude does it, over real HTTP, and every tool against a scratch
// folder. docs/claude.md says what it is for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { serve } from './fixture.js';
import { Auth } from '../src/auth.js';
import { redirectAllowed } from '../src/oauth.js';

const PASSWORD = 'correct horse battery';
const CLAUDE = 'https://claude.ai/oauth/mcp-client-metadata';
const CLAUDE_CODE = 'https://claude.ai/oauth/claude-code-client-metadata';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const DOCS = {
  [CLAUDE]: { client_id: CLAUDE, client_name: 'Claude', redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' },
  [CLAUDE_CODE]: { client_id: CLAUDE_CODE, client_name: 'Claude Code', redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'], token_endpoint_auth_method: 'none' },
  'https://claude.ai/oauth/liar': { client_id: 'https://claude.ai/oauth/someone-else', redirect_uris: [CALLBACK] },
};
const fetchClient = async (url) => {
  if (!DOCS[url]) throw new Error('404');
  return DOCS[url];
};

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};
const form = (o) => ({ raw: new URLSearchParams(o).toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });

async function server(t) {
  return serve({ password: PASSWORD }, { fetchClient }, t);
}

/** Signs in as Claude does: the page, the password, the code, the tokens. */
async function connect(s, { client = CLAUDE, redirect = CALLBACK, password = PASSWORD } = {}) {
  const { verifier, challenge } = pkce();
  const q = {
    response_type: 'code', client_id: client, redirect_uri: redirect, code_challenge: challenge,
    code_challenge_method: 'S256', state: 'xyz', scope: 'todos', resource: `${s.base}/mcp`,
  };
  const page = await s.call('GET', `/oauth/authorize?${new URLSearchParams(q)}`);
  assert.equal(page.status, 200, page.text);
  const answer = await s.call('POST', '/oauth/authorize', form({ ...q, password, decision: 'allow' }));
  if (answer.status !== 302) return { page, answer };
  const back = new URL(answer.headers.get('location'));
  const code = back.searchParams.get('code');
  const tokens = await s.call('POST', '/oauth/token', form({
    grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: client, code_verifier: verifier, resource: `${s.base}/mcp`,
  }));
  return { page, answer, back, code, verifier, tokens: tokens.json, tokenStatus: tokens.status };
}

let ids = 1;
async function rpc(s, token, method, params, extra = {}) {
  const r = await s.call('POST', '/mcp', {
    body: { jsonrpc: '2.0', id: ids++, method, ...(params ? { params } : {}) },
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream', ...extra },
  });
  return r;
}
async function tool(s, token, name, args = {}) {
  const r = await rpc(s, token, 'tools/call', { name, arguments: args });
  assert.equal(r.status, 200, r.text);
  assert.ok(r.json.result, r.text);
  if (r.json.result.isError) return { error: r.json.result.content[0].text };
  return JSON.parse(r.json.result.content[0].text);
}

test('signed out, /mcp answers 401 and says where to sign in; the discovery documents name this server', async (t) => {
  const s = await server(t);
  const r = await s.call('POST', '/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} } });
  assert.equal(r.status, 401);
  assert.equal(r.headers.get('www-authenticate'), `Bearer resource_metadata="${s.base}/.well-known/oauth-protected-resource/mcp", scope="todos"`);
  const resource = (await s.call('GET', '/.well-known/oauth-protected-resource/mcp')).json;
  assert.deepEqual(resource.authorization_servers, [s.base]);
  assert.equal(resource.resource, `${s.base}/mcp`);
  assert.deepEqual((await s.call('GET', '/.well-known/oauth-protected-resource')).json, resource);
  const meta = (await s.call('GET', '/.well-known/oauth-authorization-server')).json;
  assert.equal(meta.issuer, s.base);
  assert.equal(meta.client_id_metadata_document_supported, true);
  assert.deepEqual(meta.token_endpoint_auth_methods_supported, ['none']);
  assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);
  // behind the tunnel, the address is the one the world uses
  const behind = await s.call('GET', '/.well-known/oauth-authorization-server', { headers: { 'X-Forwarded-Host': 'dvarim.example.org', 'X-Forwarded-Proto': 'https' } });
  assert.equal(behind.json.token_endpoint, 'https://dvarim.example.org/oauth/token');
  // a token that is no token is refused as well
  assert.equal((await rpc(s, 'dva_nope.nope', 'tools/list')).status, 401);
});

test('signing in as Claude: the page, a wrong password, the code once, PKCE, then tools', async (t) => {
  const s = await server(t);
  const wrong = await connect(s, { password: 'nope' });
  assert.match(wrong.page.text, /Connect Claude to Dvarim\?/u);
  assert.match(wrong.page.text, /Asked by claude\.ai, which sends you back to claude\.ai/u);
  assert.equal(wrong.page.headers.get('x-frame-options'), 'DENY');
  assert.equal(wrong.answer.status, 401);
  assert.match(wrong.answer.text, /That password is not right/u);

  const c = await connect(s);
  assert.equal(c.answer.status, 302);
  assert.equal(c.back.origin + c.back.pathname, CALLBACK);
  assert.equal(c.back.searchParams.get('state'), 'xyz');
  assert.equal(c.back.searchParams.get('iss'), s.base);
  assert.equal(c.tokenStatus, 200);
  assert.match(c.tokens.access_token, /^dva_/u);
  assert.match(c.tokens.refresh_token, /^dvr_/u);
  assert.equal(c.tokens.token_type, 'Bearer');

  // the same code again is refused
  const again = await s.call('POST', '/oauth/token', form({ grant_type: 'authorization_code', code: c.code, redirect_uri: CALLBACK, client_id: CLAUDE, code_verifier: c.verifier }));
  assert.equal(again.status, 400);
  assert.equal(again.json.error, 'invalid_grant');

  // a code with the wrong verifier is refused, and used up all the same
  const { challenge } = pkce();
  const q = { response_type: 'code', client_id: CLAUDE, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: 'S256' };
  const loc = new URL((await s.call('POST', '/oauth/authorize', form({ ...q, password: PASSWORD, decision: 'allow' }))).headers.get('location'));
  const bad = await s.call('POST', '/oauth/token', form({ grant_type: 'authorization_code', code: loc.searchParams.get('code'), redirect_uri: CALLBACK, client_id: CLAUDE, code_verifier: pkce().verifier }));
  assert.equal(bad.json.error, 'invalid_grant');

  // Cancel goes back with access_denied
  const no = await s.call('POST', '/oauth/authorize', form({ ...q, state: 's1', decision: 'deny' }));
  assert.equal(new URL(no.headers.get('location')).searchParams.get('error'), 'access_denied');

  const init = await rpc(s, c.tokens.access_token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.status, 200);
  assert.equal(init.json.result.protocolVersion, '2025-06-18');
  assert.equal(init.json.result.serverInfo.name, 'dvarim');
  assert.deepEqual(init.json.result.capabilities, { tools: { listChanged: false } });
  const later = await rpc(s, c.tokens.access_token, 'initialize', { protocolVersion: '2099-01-01' });
  assert.equal(later.json.result.protocolVersion, '2025-11-25', 'a version it does not know: its newest');
  const note = await s.call('POST', '/mcp', { body: { jsonrpc: '2.0', method: 'notifications/initialized' }, headers: { Authorization: `Bearer ${c.tokens.access_token}` } });
  assert.equal(note.status, 202);
  assert.equal(note.text, '');
  const list = await rpc(s, c.tokens.access_token, 'tools/list');
  assert.deepEqual(list.json.result.tools.map((x) => x.name),
    ['list_tasks', 'search_tasks', 'get_task', 'list_projects', 'add_task', 'update_task', 'complete_task', 'reopen_task', 'move_task']);
  assert.equal((await rpc(s, c.tokens.access_token, 'tools/list', null, { 'MCP-Protocol-Version': '2099-01-01' })).status, 400);
  assert.equal((await rpc(s, c.tokens.access_token, 'nonsense')).json.error.code, -32601);
});

test('the tools: add, find, change, move, complete and reopen, all on disk', async (t) => {
  const s = await server(t);
  const { tokens } = await connect(s);
  const tok = tokens.access_token;

  const state = await tool(s, tok, 'list_projects');
  assert.match(state.today, /^\d{4}-\d{2}-\d{2}$/u);

  const added = await tool(s, tok, 'add_task', { title: 'Send the chapter to Edwina', when: 'tomorrow', tags: ['work'], notes: 'the second draft', checklist: ['proofread', { text: 'footnotes', done: true }] });
  assert.equal(added.title, 'Send the chapter to Edwina');
  const tomorrow = new Date(`${state.today}T00:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  assert.equal(added.when, tomorrow.toISOString().slice(0, 10));
  assert.deepEqual(added.tags, ['work']);
  assert.deepEqual(added.checklist, [{ text: 'proofread', done: false }, { text: 'footnotes', done: true }]);

  const inbox = await tool(s, tok, 'add_task', { title: 'Buy candles' });
  assert.equal(inbox.inbox, true);
  assert.deepEqual((await tool(s, tok, 'list_tasks', { list: 'inbox' })).items.map((x) => x.title), ['Buy candles']);

  const quick = await tool(s, tok, 'add_task', { title: 'Call the plumber #home', quick: true });
  assert.equal(quick.title, 'Call the plumber');
  assert.deepEqual(quick.tags, ['home']);

  const upcoming = await tool(s, tok, 'list_tasks', { list: 'upcoming', days: 3 });
  assert.ok(upcoming.days.some((d) => d.items.some((x) => x.id === added.id)));

  const found = await tool(s, tok, 'search_tasks', { query: 'chapter' });
  assert.deepEqual(found.todos.map((x) => x.id), [added.id]);
  assert.equal((await tool(s, tok, 'get_task', { id: added.id })).notes, 'the second draft');

  const changed = await tool(s, tok, 'update_task', { id: added.id, title: 'Send chapter 3 to Edwina', when: null, deadline: '2030-01-15' });
  assert.equal(changed.title, 'Send chapter 3 to Edwina');
  assert.equal(changed.when, undefined);
  assert.equal(changed.deadline, '2030-01-15');
  const someday = await tool(s, tok, 'update_task', { id: inbox.id, when: 'someday' });
  assert.equal(someday.someday, true);

  // into a project made in the app
  const project = (await s.call('POST', '/api/projects', { body: { name: 'Ishmael' }, headers: { Authorization: `Bearer ${tok}` } }));
  assert.equal(project.status, 401, 'an MCP token opens /mcp, nothing else');
  const auth = Auth.load(s.root, s.authFile);
  const device = auth.addToken('laptop');
  const p = (await s.call('POST', '/api/projects', { body: { name: 'Ishmael' }, headers: { Authorization: `Bearer ${device}` } })).json;
  const moved = await tool(s, tok, 'move_task', { id: added.id, to: 'project', project_id: p.id });
  assert.deepEqual(moved.project, { id: p.id, name: 'Ishmael' });
  const inProject = await tool(s, tok, 'list_tasks', { project_id: p.id });
  assert.deepEqual(inProject.items.map((x) => x.id), [added.id]);
  assert.match((await tool(s, tok, 'move_task', { id: added.id, to: 'area' })).error, /area_id/u);

  const done = await tool(s, tok, 'complete_task', { id: added.id });
  assert.equal(done.todo.status, 'done');
  assert.equal(done.next, null);
  assert.equal((await tool(s, tok, 'reopen_task', { id: added.id })).status, 'open');

  // on disk, in the project's own file
  const file = (await s.call('GET', `/api/todos/${added.id}`, { headers: { Authorization: `Bearer ${device}` } })).json.file;
  const { readFileSync } = await import('node:fs');
  assert.match(readFileSync(`${s.root}/${file}`, 'utf8'), /Send chapter 3 to Edwina/u);

  assert.match((await tool(s, tok, 'get_task', { id: 'zzzzzzzz' })).error, /not found/u);
  assert.match((await tool(s, tok, 'add_task', { title: 'x', when: 'the day pigs fly' })).error, /could not read/u);
  // a device token works here too, for a client that sends a fixed header
  assert.equal((await tool(s, device, 'list_tasks', { list: 'today' })).items.length >= 0, true);
});

test('refreshing hands out the next token and retires the last; removing the connection in Settings stops it at once', async (t) => {
  const s = await server(t);
  const { tokens } = await connect(s);
  const next = await s.call('POST', '/oauth/token', form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: CLAUDE }));
  assert.equal(next.status, 200);
  assert.notEqual(next.json.refresh_token, tokens.refresh_token);
  assert.equal((await s.call('POST', '/oauth/token', form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token }))).json.error, 'invalid_grant');
  assert.equal((await rpc(s, next.json.access_token, 'tools/list')).status, 200);

  const login = await s.call('POST', '/api/login', { body: { password: PASSWORD } });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const devices = (await s.call('GET', '/api/tokens', { headers: { Cookie: cookie } })).json.tokens;
  assert.deepEqual(devices.map((d) => [d.name, d.connector]), [['Claude', true]]);
  // a second connection gets a name of its own
  await connect(s);
  assert.deepEqual((await s.call('GET', '/api/tokens', { headers: { Cookie: cookie } })).json.tokens.map((d) => d.name), ['Claude', 'Claude 2']);

  assert.deepEqual((await s.call('DELETE', '/api/tokens/Claude', { headers: { Cookie: cookie } })).json, { removed: true });
  assert.equal((await rpc(s, next.json.access_token, 'tools/list')).status, 401);
  assert.equal((await s.call('POST', '/oauth/token', form({ grant_type: 'refresh_token', refresh_token: next.json.refresh_token }))).json.error, 'invalid_grant');
});

test('only apps from the hosts allowed, and only back to where they say', async (t) => {
  const s = await server(t);
  const { challenge } = pkce();
  const ask = (o) => s.call('GET', `/oauth/authorize?${new URLSearchParams({ response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', ...o })}`);
  const stranger = await ask({ client_id: 'https://evil.example/client', redirect_uri: 'https://evil.example/cb' });
  assert.equal(stranger.status, 400);
  assert.match(stranger.text, /evil\.example is not one of the apps/u);
  assert.equal((await ask({ client_id: 'http://claude.ai/oauth/mcp-client-metadata', redirect_uri: CALLBACK })).status, 400);
  assert.match((await ask({ client_id: 'https://claude.ai/oauth/liar', redirect_uri: CALLBACK })).text, /described a different app/u);
  const elsewhere = await ask({ client_id: CLAUDE, redirect_uri: 'https://evil.example/cb' });
  assert.equal(elsewhere.status, 400);
  assert.match(elsewhere.text, /does not list as its own/u);
  // without PKCE, back to the app with an error, not here
  const noPkce = await s.call('GET', `/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: CLAUDE, redirect_uri: CALLBACK, state: 'q' })}`);
  assert.equal(noPkce.status, 302);
  assert.equal(new URL(noPkce.headers.get('location')).searchParams.get('error'), 'invalid_request');

  // Claude Code: back to this computer, on whatever port it chose
  const cc = await connect(s, { client: CLAUDE_CODE, redirect: 'http://localhost:53682/callback' });
  assert.match(cc.page.text, /Connect Claude Code to Dvarim\?/u);
  assert.match(cc.page.text, /sends you back to this computer/u);
  assert.equal(cc.tokenStatus, 200);
  assert.equal(redirectAllowed('http://127.0.0.1:9/callback', DOCS[CLAUDE_CODE], CLAUDE_CODE), true);
  assert.equal(redirectAllowed('http://127.0.0.1:9/other', DOCS[CLAUDE_CODE], CLAUDE_CODE), false);
  assert.equal(redirectAllowed('http://evil.example/callback', DOCS[CLAUDE_CODE], CLAUDE_CODE), false);
});

test('with no password set, /mcp is open as the rest of the API is, and there is nothing to sign in with', async (t) => {
  const s = await serve({}, { fetchClient }, t);
  const r = await s.call('POST', '/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
  assert.equal(r.status, 200);
  const { challenge } = pkce();
  const page = await s.call('GET', `/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: CLAUDE, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: 'S256' })}`);
  assert.equal(page.status, 400);
  assert.match(page.text, /Set a password first/u);
});

test('a browser\'s Allow carries its origin: this site\'s is taken, another site\'s or "null" is refused', async (t) => {
  // with Referrer-Policy: no-referrer every browser posts the form as Origin: null,
  // which the cross-site check refuses: the page must not send it
  const s = await server(t);
  const { challenge } = pkce();
  const q = {
    response_type: 'code', client_id: CLAUDE, redirect_uri: CALLBACK, code_challenge: challenge,
    code_challenge_method: 'S256', state: 'xyz', scope: 'todos', resource: `${s.base}/mcp`,
  };
  const page = await s.call('GET', `/oauth/authorize?${new URLSearchParams(q)}`);
  assert.equal(page.headers.get('referrer-policy'), 'same-origin');
  const post = (origin) => {
    const f = form({ ...q, password: PASSWORD, decision: 'allow' });
    return s.call('POST', '/oauth/authorize', { raw: f.raw, headers: { ...f.headers, Origin: origin } });
  };
  assert.equal((await post('null')).status, 403);
  assert.equal((await post('https://elsewhere.example')).status, 403);
  const ok = await post(s.base);
  assert.equal(ok.status, 302);
  assert.ok(new URL(ok.headers.get('location')).searchParams.get('code'));
});

test('a code taken to the site\'s root /token is exchanged as at /oauth/token; the token endpoint answers a web page\'s preflight', async (t) => {
  // Claude has been seen ignoring token_endpoint and posting to /token (anthropics/claude-ai-mcp#1211)
  const s = await server(t);
  const { verifier, challenge } = pkce();
  const q = {
    response_type: 'code', client_id: CLAUDE, redirect_uri: CALLBACK, code_challenge: challenge,
    code_challenge_method: 'S256', state: 'xyz', scope: 'todos', resource: `${s.base}/mcp`,
  };
  const answer = await s.call('POST', '/authorize', form({ ...q, password: PASSWORD, decision: 'allow' }));
  assert.equal(answer.status, 302, answer.text);
  const code = new URL(answer.headers.get('location')).searchParams.get('code');
  const tokens = await s.call('POST', '/token', form({
    grant_type: 'authorization_code', code, redirect_uri: CALLBACK, client_id: CLAUDE, code_verifier: verifier, resource: `${s.base}/mcp`,
  }));
  assert.equal(tokens.status, 200, tokens.text);
  assert.equal(tokens.headers.get('access-control-allow-origin'), '*');
  const r = await rpc(s, tokens.json.access_token, 'tools/list');
  assert.equal(r.status, 200);
  const pre = await s.call('OPTIONS', '/oauth/token', { headers: { Origin: 'https://claude.ai', 'Access-Control-Request-Method': 'POST' } });
  assert.equal(pre.status, 204);
  assert.match(pre.headers.get('access-control-allow-headers'), /Content-Type/u);
  assert.equal((await s.call('GET', '/.well-known/openid-configuration')).status, 404, 'not the app\'s page');
});
