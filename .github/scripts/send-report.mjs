// Emails a build report from the automation user via Microsoft Graph, with screenshots inline.
// Usage: node send-report.mjs --subject "..." --html report.html [--images a.png b.jpg ...]
// In the HTML, reference image N (0-based) as <img src="cid:img0">; unreferenced images are appended.
// Env: REPORT_TO, AZURE_TENANT_ID, CS_MCP_CLIENT_ID (+ the signed-in /tmp/m365-state.json).
import { readFileSync, existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { basename, extname, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i < 0 ? undefined : args[i + 1]; };
const images = (() => { const i = args.indexOf('--images'); return i < 0 ? [] : args.slice(i + 1).filter((a) => !a.startsWith('--')); })();
const subject = opt('subject');
const htmlPath = opt('html');
const to = process.env.REPORT_TO;
if (!subject || !htmlPath || !to) { console.error('need --subject, --html and REPORT_TO'); process.exit(1); }

const tokenPath = '/tmp/graph-mail-token.json';
const fresh = existsSync(tokenPath) && JSON.parse(readFileSync(tokenPath, 'utf8')).expires_on - 300 > Date.now() / 1000;
if (!fresh) {
  if (!existsSync(process.env.STATE_PATH ?? '/tmp/m365-state.json')) execFileSync(process.execPath, [join(here, 'm365-login.mjs')], { stdio: 'inherit' });
  execFileSync(process.execPath, [join(here, 'cs-mcp-token.mjs')], { stdio: 'inherit',
    env: { ...process.env, SCOPE: 'https://graph.microsoft.com/Mail.Send offline_access', TOKEN_PATH: tokenPath } });
}
const token = JSON.parse(readFileSync(tokenPath, 'utf8')).access_token;

// Graph sendMail requests must stay under ~4 MB; skip images beyond a 3 MB budget.
const budget = 3 * 1024 * 1024;
let used = 0;
const attachments = [];
const skipped = [];
images.forEach((file, n) => {
  const size = statSync(file).size;
  if (used + size > budget) { skipped.push(basename(file)); return; }
  used += size;
  const type = extname(file).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg';
  attachments.push({ '@odata.type': '#microsoft.graph.fileAttachment', name: basename(file), contentType: type,
    contentId: `img${n}`, isInline: true, contentBytes: readFileSync(file).toString('base64') });
});

let html = readFileSync(htmlPath, 'utf8');
const extra = attachments.filter((a) => !html.includes(`cid:${a.contentId}`))
  .map((a) => `<p><b>${a.name}</b><br><img src="cid:${a.contentId}" style="max-width:900px;border:1px solid #ddd"></p>`).join('');
html += extra + (skipped.length ? `<p><i>Not attached (size limit): ${skipped.join(', ')}. See the PR.</i></p>` : '');

const res = await fetch('https://graph.microsoft.com/v1.0/me/sendMail', { method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ message: { subject, body: { contentType: 'HTML', content: html },
    toRecipients: to.split(',').map((a) => ({ emailAddress: { address: a.trim() } })), attachments } }) });
if (res.status !== 202) { console.error(`sendMail failed ${res.status}: ${(await res.text()).slice(0, 300)}`); process.exit(2); }
console.log(`report sent to ${to} (${attachments.length} screenshots${skipped.length ? `, ${skipped.length} skipped` : ''})`);
