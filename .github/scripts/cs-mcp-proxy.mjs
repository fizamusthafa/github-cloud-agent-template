// Stdio MCP server that forwards tool calls to the hosted Copilot Studio MCP.
// initialize/tools/list are answered from cs-mcp-snapshot.json so startup is instant; the headless
// sign-in (m365-login.mjs + cs-mcp-token.mjs) runs in the background and tool calls wait for it.
// Env: CS_MCP_ENV_ID, AZURE_TENANT_ID, CS_MCP_CLIENT_ID, DEMO_USER/DEMO_PASS/DEMO_TOTP (only for sign-in).
import { createInterface } from 'node:readline';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const snapshot = JSON.parse(readFileSync(join(here, 'cs-mcp-snapshot.json'), 'utf8'));
const env = (k) => process.env[k] ?? process.env[`COPILOT_MCP_${k}`];
const envId = env('CS_MCP_ENV_ID');
const tenant = env('AZURE_TENANT_ID');
const clientId = env('CS_MCP_CLIENT_ID');
const tokenPath = process.env.TOKEN_PATH ?? '/tmp/cs-mcp-token.json';
const scope = 'https://api.powerplatform.com/CopilotFlows.ChatAssistant.Execute offline_access';
const log = (m) => process.stderr.write(`[cs-mcp-proxy] ${m}\n`);
if (!envId || !tenant || !clientId) { log('CS_MCP_ENV_ID, AZURE_TENANT_ID and CS_MCP_CLIENT_ID are required'); process.exit(1); }

const enc = envId.replaceAll('-', '').toLowerCase();
const url = `https://${enc.slice(0, -2)}.${enc.slice(-2)}.environment.api.powerplatform.com/copilotflows/agenticbuilder/mcp?api-version=1`;

const readToken = () => (existsSync(tokenPath) ? JSON.parse(readFileSync(tokenPath, 'utf8')) : null);

async function refresh(tok) {
  const res = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, { method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, grant_type: 'refresh_token', refresh_token: tok.refresh_token, scope }) });
  const t = await res.json();
  if (!t.access_token) return null;
  const out = { access_token: t.access_token, refresh_token: t.refresh_token ?? tok.refresh_token,
    expires_on: Math.floor(Date.now() / 1000) + t.expires_in };
  writeFileSync(tokenPath, JSON.stringify(out), { mode: 0o600 });
  return out;
}

async function signIn() {
  log('no usable token; running headless sign-in');
  const childEnv = { ...process.env, AZURE_TENANT_ID: tenant, CS_MCP_CLIENT_ID: clientId, TOKEN_PATH: tokenPath };
  for (const k of ['DEMO_USER', 'DEMO_PASS', 'DEMO_TOTP']) childEnv[k] = env(k);
  const opts = { cwd: here, env: childEnv, timeout: 180000 };
  await run(process.execPath, [join(here, 'm365-login.mjs')], opts);
  await run(process.execPath, [join(here, 'cs-mcp-token.mjs')], opts);
  return readToken();
}

let cached;
let signingIn;
async function accessToken() {
  cached ??= readToken();
  if (cached && cached.expires_on - 300 > Date.now() / 1000) return cached.access_token;
  if (cached?.refresh_token) cached = await refresh(cached);
  if (!cached) cached = await (signingIn ??= signIn().finally(() => { signingIn = undefined; }));
  if (!cached) throw new Error('could not obtain a Copilot Studio MCP token');
  return cached.access_token;
}

let session;
const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);

async function post(msg) {
  const res = await fetch(url, { method: 'POST', headers: {
    Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream', ...(session && { 'Mcp-Session-Id': session }) },
    body: JSON.stringify(msg) });
  session = res.headers.get('mcp-session-id') ?? session;
  const text = await res.text();
  const messages = [];
  if (text.trimStart().startsWith('{')) messages.push(JSON.parse(text));
  else for (const line of text.split(/\r?\n/)) if (line.startsWith('data:') && line.slice(5).trim()) messages.push(JSON.parse(line.slice(5)));
  return { status: res.status, text, messages };
}

// Upstream session is opened lazily; MCP startup is answered from the snapshot so it never waits on sign-in.
let upstream;
const ensureUpstream = () => (upstream ??= (async () => {
  session = undefined;
  const init = await post({ jsonrpc: '2.0', id: 'proxy-init', method: 'initialize',
    params: { protocolVersion: snapshot.initialize.protocolVersion, capabilities: {}, clientInfo: { name: 'cs-mcp-proxy', version: '1' } } });
  if (init.status !== 200) throw new Error(`upstream initialize ${init.status}: ${init.text.slice(0, 300)}`);
  await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
})().catch((e) => { upstream = undefined; throw e; }));

async function forward(msg, retried = false) {
  await ensureUpstream();
  const res = await post(msg);
  if ((res.status === 401 || res.status === 404) && !retried) {
    if (res.status === 401) cached = null;
    upstream = undefined;
    return forward(msg, true);
  }
  if (res.status >= 400) {
    if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: `upstream ${res.status}: ${res.text.slice(0, 300)}` } });
    return;
  }
  res.messages.forEach(send);
}

function handleLocally(msg) {
  if (msg.method === 'initialize') return { ...snapshot.initialize, protocolVersion: msg.params?.protocolVersion ?? snapshot.initialize.protocolVersion };
  if (msg.method === 'tools/list') return { tools: snapshot.tools };
  if (msg.method === 'ping') return {};
  return undefined;
}

ensureUpstream().catch((e) => log(`background sign-in: ${e.message}`));

const rl = createInterface({ input: process.stdin });
let chain = Promise.resolve();
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method?.startsWith('notifications/')) return;
  const local = handleLocally(msg);
  if (local) { send({ jsonrpc: '2.0', id: msg.id, result: local }); return; }
  chain = chain.then(() => forward(msg)).catch((e) => {
    log(e.message);
    if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: e.message } });
  });
});
