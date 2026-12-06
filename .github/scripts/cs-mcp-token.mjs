// Gets a delegated token for the hosted Copilot Studio MCP by running an auth-code + PKCE flow
// in a browser that reuses the signed-in session from m365-login.mjs (no prompts expected).
// Writes { access_token, refresh_token, expires_on } to TOKEN_PATH (default /tmp/cs-mcp-token.json).
import { chromium } from 'playwright';
import { createHash, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const tenant = process.env.AZURE_TENANT_ID;
const clientId = process.env.CS_MCP_CLIENT_ID;
const statePath = process.env.STATE_PATH ?? '/tmp/m365-state.json';
const tokenPath = process.env.TOKEN_PATH ?? '/tmp/cs-mcp-token.json';
const scope = process.env.SCOPE ?? 'https://api.powerplatform.com/CopilotFlows.ChatAssistant.Execute offline_access';
const redirect = 'http://localhost';
if (!tenant || !clientId) { console.error('AZURE_TENANT_ID and CS_MCP_CLIENT_ID required'); process.exit(1); }

const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const authorize = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize?` + new URLSearchParams({
  client_id: clientId, response_type: 'code', redirect_uri: redirect, scope,
  code_challenge: challenge, code_challenge_method: 'S256', prompt: 'none' });

const channel = process.env.BROWSER_CHANNEL === 'chromium' ? undefined : (process.env.BROWSER_CHANNEL ?? 'chrome');
const browser = await chromium.launch({ channel, headless: true });
const context = await browser.newContext({ storageState: statePath, ignoreHTTPSErrors: true });
const page = await context.newPage();
let code, error;
const capture = (url) => {
  const u = new URL(url);
  if (u.origin !== redirect) return false;
  code ??= u.searchParams.get('code');
  error ??= u.searchParams.get('error_description') ?? u.searchParams.get('error');
  return true;
};
page.on('request', (req) => { capture(req.url()); });
await page.route((u) => u.origin === redirect, async (route) => {
  capture(route.request().url());
  await route.fulfill({ status: 200, body: 'ok' });
});
await page.goto(authorize).catch(() => {});
for (let i = 0; i < 30 && !code && !error; i++) await page.waitForTimeout(1000);
const stuck = code || error ? '' : `${new URL(page.url()).host}${new URL(page.url()).pathname}: ${(await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300)}`;
await browser.close();
if (!code) { console.error(`no auth code: ${error ?? stuck}`); process.exit(2); }

const res = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, { method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ client_id: clientId, grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier, scope }) });
const tok = await res.json();
if (!tok.access_token) { console.error(`token exchange failed: ${tok.error_description ?? res.status}`); process.exit(3); }
writeFileSync(tokenPath, JSON.stringify({ access_token: tok.access_token, refresh_token: tok.refresh_token,
  expires_on: Math.floor(Date.now() / 1000) + tok.expires_in }), { mode: 0o600 });
console.log(`token saved to ${tokenPath} (expires in ${tok.expires_in}s)`);
