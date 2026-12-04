// Signs the automation user into Microsoft 365 (password + TOTP) and saves the
// browser storage state so the agent's Playwright MCP starts already signed in.
import { chromium } from 'playwright';
import { authenticator } from 'otplib';

const { DEMO_USER, DEMO_PASS, DEMO_TOTP } = process.env;
const STATE_PATH = process.env.STATE_PATH ?? '/tmp/m365-state.json';
const START_URL = process.env.START_URL ?? 'https://copilotstudio.microsoft.com/';
const WARM_URLS = ['https://make.powerapps.com/', 'https://make.powerautomate.com/'];

if (!DEMO_USER || !DEMO_PASS || !DEMO_TOTP) {
  console.error('DEMO_USER, DEMO_PASS and DEMO_TOTP must be set');
  process.exit(1);
}

const channel = process.env.BROWSER_CHANNEL === 'chromium' ? undefined : (process.env.BROWSER_CHANNEL ?? 'chrome');
const browser = await chromium.launch({ channel, headless: true });
// The agent firewall intercepts TLS with its own CA.
const context = await browser.newContext({ locale: 'en-US', ignoreHTTPSErrors: true });
const page = await context.newPage();
const shot = (name) => page.screenshot({ path: `/tmp/m365-login-${name}.png`, fullPage: true }).catch(() => {});

async function step(name, fn) {
  try { await fn(); console.log(`ok: ${name}`); }
  catch (e) { await shot(name); throw new Error(`${name}: ${e.message}`); }
}

try {
  await page.goto(START_URL, { waitUntil: 'commit', timeout: 60000 });

  await step('username', async () => {
    await page.locator('input[type=email]').fill(DEMO_USER, { timeout: 30000 });
    await page.locator('input[type=submit]').click();
  });

  await step('password', async () => {
    await page.locator('input[type=password]').fill(DEMO_PASS, { timeout: 30000 });
    await page.locator('input[type=submit]').click();
  });

  await step('totp', async () => {
    const otc = page.locator('input[name=otc], #idTxtBx_SAOTCC_OTC, input[placeholder="Code"]').first();
    // If another method is the default, switch to the authenticator code.
    if (!(await otc.waitFor({ state: 'visible', timeout: 30000 }).then(() => true, () => false))) {
      await page.getByText(/sign in another way|other ways to sign in/i).first().click();
      await page.getByText(/use a verification code/i).first().click();
    }
    // Avoid submitting a code that expires mid-request.
    if (authenticator.timeRemaining() < 5) await page.waitForTimeout(6000);
    await otc.fill(authenticator.generate(DEMO_TOTP.replace(/\s/g, '')), { timeout: 30000 });
    await page.locator('#idSubmit_SAOTCC_Continue, input[type=submit]').first().click();
  });

  await step('stay-signed-in', async () => {
    const kmsi = page.locator('#idSIButton9');
    if (await kmsi.waitFor({ state: 'visible', timeout: 15000 }).then(() => true, () => false)) await kmsi.click();
  });

  await step('landing', async () => {
    // Skip Entra interrupts such as the MFA registration nudge or a late "Stay signed in?".
    const deadline = Date.now() + 60000;
    while (/login\.microsoftonline\.com|login\.live\.com/.test(new URL(page.url()).host)) {
      if (Date.now() > deadline) throw new Error(`stuck on ${new URL(page.url()).pathname}`);
      const notNow = page.getByRole('link', { name: /not now|skip for now/i }).or(page.getByRole('button', { name: /not now|skip for now/i }));
      if (await notNow.first().isVisible()) { await notNow.first().click(); console.log('skipped interrupt'); }
      else if (await page.locator('#idSIButton9').isVisible()) await page.locator('#idSIButton9').click();
      await page.waitForTimeout(1500);
    }
    await page.waitForTimeout(8000);
    console.log(`landed on ${new URL(page.url()).host}: ${await page.title()}`);
    await shot('landing');
  });

  for (const url of WARM_URLS) {
    await page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForTimeout(5000);
  }

  await context.storageState({ path: STATE_PATH });
  console.log(`saved storage state to ${STATE_PATH}`);
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}
