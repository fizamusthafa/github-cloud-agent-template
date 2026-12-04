// Registers a third-party authenticator (TOTP) for DEMO_USER and writes the seed to TOTP_OUT.
// Runs headed so a human can step in if Microsoft changes the wizard. Never prints the seed.
import { chromium } from 'playwright';
import { authenticator } from 'otplib';
import { writeFileSync } from 'node:fs';

const { DEMO_USER, DEMO_PASS, TOTP_OUT } = process.env;
if (!DEMO_USER || !DEMO_PASS || !TOTP_OUT) { console.error('DEMO_USER, DEMO_PASS, TOTP_OUT required'); process.exit(1); }

const browser = await chromium.launch({ channel: 'msedge', headless: false, slowMo: 150 });
const page = await (await browser.newContext({ locale: 'en-US' })).newPage();
const visible = (loc, timeout = 8000) => loc.first().isVisible({ timeout }).catch(() => false);
const clickIf = async (loc, timeout) => { if (await visible(loc, timeout)) { await loc.first().click(); return true; } return false; };
const log = (m) => console.log(`[totp] ${m}`);

try {
  await page.goto('https://mysignins.microsoft.com/security-info');
  await page.locator('input[type=email]').fill(DEMO_USER);
  await page.locator('input[type=submit]').click();
  await page.locator('input[type=password]').fill(DEMO_PASS);
  await page.locator('input[type=submit]').click();
  log('password submitted');

  // Either the "More information required" interrupt or the Security info page.
  if (await clickIf(page.getByRole('button', { name: /^next$/i }), 15000)) log('proof-up interrupt');
  await clickIf(page.locator('#idSIButton9'), 5000);

  if (!(await visible(page.getByText(/different authenticator app/i), 15000))) {
    log('opening Add sign-in method');
    await page.getByText(/add sign-in method/i).first().click();
    const authApp = page.getByText(/^(authenticator app|microsoft authenticator)$/i);
    if (await visible(page.getByRole('combobox'), 3000)) {
      await page.getByRole('combobox').first().click();
      await page.getByRole('option', { name: /authenticator app/i }).click();
      await page.getByRole('button', { name: /^add$/i }).click();
    } else {
      await authApp.first().click();
    }
  }

  await page.getByText(/different authenticator app/i).first().click();
  log('chose different authenticator app');
  await page.getByRole('button', { name: /^next$/i }).first().click();
  await page.getByText(/can.t scan (the )?image/i).first().click();

  const body = await page.locator('body').innerText();
  const m = body.match(/secret key:?\s*([a-z2-7 ]{16,})/i);
  if (!m) throw new Error('could not read the secret key from the page');
  const seed = m[1].replace(/\s/g, '').toUpperCase();
  writeFileSync(TOTP_OUT, seed, { mode: 0o600 });
  log('seed captured');

  await page.getByRole('button', { name: /^next$/i }).first().click();
  if (authenticator.timeRemaining() < 8) await page.waitForTimeout(9000);
  await page.locator('input[type=text], input[inputmode=numeric]').last().fill(authenticator.generate(seed));
  await page.getByRole('button', { name: /^(next|verify)$/i }).first().click();
  log('code submitted');

  await clickIf(page.getByRole('button', { name: /^(done|next)$/i }), 15000);
  await clickIf(page.getByRole('button', { name: /^done$/i }), 8000);
  await page.waitForTimeout(3000);
  log('registration finished');
} catch (e) {
  await page.screenshot({ path: 'register-totp-error.png', fullPage: true }).catch(() => {});
  console.error(`[totp] failed: ${e.message} (see register-totp-error.png)`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
