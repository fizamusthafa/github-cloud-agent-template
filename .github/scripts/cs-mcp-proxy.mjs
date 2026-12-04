// Stdio MCP server that forwards every JSON-RPC message to the hosted Copilot Studio MCP.
// Token: reuses TOKEN_PATH, renews with the refresh token, and falls back to the headless
// sign-in (m365-login.mjs) + silent auth-code flow (cs-mcp-token.mjs) when needed.
// Env: CS_MCP_ENV_ID, AZURE_TENANT_ID, CS_MCP_CLIENT_ID, DEMO_USER/DEMO_PASS/DEMO_TOTP (only for sign-in).
import { createInterface } from 'node:readline';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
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

function signIn() {
  log('no usable token; running headless sign-in');
  const childEnv = { ...process.env, AZURE_TENANT_ID: tenant, CS_MCP_CLIENT_ID: clientId, TOKEN_PATH: tokenPath };
  for (const k of ['DEMO_USER', 'DEMO_PASS', 'DEMO_TOTP']) childEnv[k] = env(k);
  const opts = { cwd: here, env: childEnv, stdio: ['ignore', 'ignore', 'inherit'] };
  execFileSync(process.execPath, [join(here, 'm365-login.mjs')], opts);
  execFileSync(process.execPath, [join(here, 'cs-mcp-token.mjs')], opts);
  return readToken();
}

let cached;
async function accessToken(allowSignIn) {
  cached ??= readToken();
  if (cached && cached.expires_on - 300 > Date.now() / 1000) return cached.access_token;
  if (cached?.refresh_token) cached = await refresh(cached);
  if (!cached && allowSignIn) cached = signIn();
  if (!cached) throw new Error('could not obtain a Copilot Studio MCP token');
  return cached.access_token;
}

let session;
const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);

async function forward(msg, retried = false) {
  const res = await fetch(url, { method: 'POST', headers: {
    Authorization: `Bearer ${await accessToken(msg.method === 'tools/call')}`, 'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream', ...(session && { 'Mcp-Session-Id': session }) },
    body: JSON.stringify(msg) });
  session = res.headers.get('mcp-session-id') ?? session;
  if (res.status === 401 && !retried) { cached = null; return forward(msg, true); }
  const text = await res.text();
  if (!res.ok) {
    if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: `upstream ${res.status}: ${text.slice(0, 300)}` } });
    return;
  }
  if (!text.trim()) return;
  if (text.trimStart().startsWith('{') || text.trimStart().startsWith('[')) { send(JSON.parse(text)); return; }
  for (const line of text.split(/\r?\n/)) if (line.startsWith('data:')) {
    const data = line.slice(5).trim();
    if (data) send(JSON.parse(data));
  }
}

const rl = createInterface({ input: process.stdin });
let chain = Promise.resolve();
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  chain = chain.then(() => forward(msg)).catch((e) => {
    log(e.message);
    if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: e.message } });
  });
});
