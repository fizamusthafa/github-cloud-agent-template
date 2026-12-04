// Debug helper: signs in as DEMO_USER and dumps URL + clickable texts of each page it lands on.
import { chromium } from 'playwright';
const { DEMO_USER, DEMO_PASS } = process.env;
const browser = await chromium.launch({ channel: process.env.CHANNEL || undefined, headless: false });
const ctx = await browser.newContext({ locale: 'en-US' });
ctx.on('page', p => console.log('new page:', p.url()));
const page = await ctx.newPage();
page.on('close', () => console.log('page closed at', page.url()));
page.on('crash', () => console.log('page crashed'));
browser.on('disconnected', () => console.log('browser disconnected'));
await page.goto(process.env.PROBE_URL ?? 'https://mysignins.microsoft.com/security-info');
await page.locator('input[type=email]').fill(DEMO_USER);
await page.locator('input[type=submit]').click();
await page.locator('input[type=password]').fill(DEMO_PASS);
await page.locator('input[type=submit]').click();
await page.waitForTimeout(4000);
for (const name of (process.env.PROBE_CLICKS ?? '').split('|').filter(Boolean)) {
  const btn = page.getByRole('button', { name, exact: true });
  await ((await btn.count()) ? btn : page.getByText(name)).first().click();
  await page.waitForTimeout(5000);
}
for (let i = 0; i < 3; i++) {
  await page.waitForTimeout(5000);
  const texts = await page.locator('button, a, [role=button], input[type=submit], h1, h2').evaluateAll(els =>
    els.filter(e => e.offsetParent !== null).map(e => (e.innerText || e.value || '').trim()).filter(Boolean).slice(0, 25));
  console.log(`--- ${i} ${page.url().split('?')[0]}\n${texts.join(' | ')}`);
  if (process.env.PROBE_BODY) console.log((await page.locator('body').innerText()).replace(/\n+/g, ' / ').slice(0, 1500));
  console.log(await page.locator('input:visible').evaluateAll(els => els.map(e => `${e.tagName}#${e.id}[name=${e.name}][type=${e.type}][ph=${e.placeholder}]`).join(' ')));
  await page.screenshot({ path: `probe-${i}.png` });
}
await browser.close();
