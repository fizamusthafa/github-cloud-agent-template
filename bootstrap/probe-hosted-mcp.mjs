// Probe the hosted Copilot Studio MCP endpoint with a bearer token: initialize + tools/list.
// Usage: TOKEN=... node probe-hosted-mcp.mjs <environmentId>
const envId = process.argv[2];
const token = process.env.TOKEN;
if (!envId || !token) { console.error('usage: TOKEN=... node probe-hosted-mcp.mjs <environmentId>'); process.exit(1); }

const enc = envId.replaceAll('-', '').toLowerCase();
const url = `https://${enc.slice(0, -2)}.${enc.slice(-2)}.environment.api.powerplatform.com/copilotflows/agenticbuilder/mcp?api-version=1`;
console.log(`endpoint: ${url}`);

let session;
async function rpc(method, params, id) {
  const res = await fetch(url, { method: 'POST', headers: {
    Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    ...(session && { 'Mcp-Session-Id': session }) },
    body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(id !== undefined && { id }) }) });
  session ??= res.headers.get('mcp-session-id');
  const text = await res.text();
  const json = text.startsWith('{') ? text : (text.match(/^data: (.*)$/m) || [])[1];
  return { status: res.status, www: res.headers.get('www-authenticate'), body: json ? JSON.parse(json) : text.slice(0, 400) };
}

const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'probe', version: '0.1' } }, 1);
console.log('initialize:', init.status, init.www ?? '', JSON.stringify(init.body).slice(0, 400));
if (init.status !== 200) process.exit(2);
await rpc('notifications/initialized', {});
const tools = await rpc('tools/list', {}, 2);
console.log('tools/list:', tools.status);
for (const t of tools.body?.result?.tools ?? []) console.log(` - ${t.name}: ${(t.description ?? '').slice(0, 110)}`);
