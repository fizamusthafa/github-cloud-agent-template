// Registers a third-party authenticator (TOTP) for DEMO_USER and writes the seed to TOTP_OUT.
// Runs headed so a human can step in if Microsoft changes the wizard. Never prints the seed.
import { chromium } from 'playwright';
import { authenticator } from 'otplib';
import { writeFileSync } from 'node:fs';

const { DEMO_USER, DEMO_PASS, TOTP_OUT } = process.env;
if (!DEMO_USER || !DEMO_PASS || !TOTP_OUT) { console.error('DEMO_USER, DEMO_PASS, TOTP_OUT required'); process.exit(1); }

const browser = await chromium.launch({ headless: false, slowMo: 150 });
const page = await (await browser.newContext({ locale: 'en-US' })).newPage();
const visible = (loc, timeout = 8000) => loc.first().waitFor({ state: 'visible', timeout }).then(() => true, () => false);
const clickIf = async (loc, timeout) => { if (await visible(loc, timeout)) { await loc.first().click(); return true; } return false; };
const log = (m) => console.log(`[totp] ${m}`);

try {
  await page.goto('https://mysignins.microsoft.com/security-info');
  await page.locator('input[type=email]').fill(DEMO_USER);
  await page.locator('input[type=submit]').click();
  await page.locator('input[type=password]').fill(DEMO_PASS);
  await page.locator('input[type=submit]').click();
  log('password submitted');

  // Walk forward only until the "different app" option shows; extra Next clicks pick Microsoft Authenticator.
  const different = page.getByText(/different authenticat(ion|or) app/i);
  const deadline = Date.now() + 60000;
  while (!(await visible(different, 2000))) {
    if (Date.now() > deadline) throw new Error('"different authentication app" option never appeared');
    if (/mysignins\.microsoft\.com\/security-info/.test(page.url()) && await clickIf(page.getByText(/add sign-in method/i), 2000)) {
      log('opening Add sign-in method');
      if (await visible(page.getByRole('combobox'), 3000)) {
        await page.getByRole('combobox').first().click();
        await page.getByRole('option', { name: /authenticator app/i }).click();
        await page.getByRole('button', { name: /^add$/i }).click();
      } else {
        await clickIf(page.getByText(/^(authenticator app|microsoft authenticator)$/i), 3000);
      }
    } else if (/login\.microsoftonline\.com/.test(page.url())) {
      if (await clickIf(page.getByRole('button', { name: /^(next|yes)$/i }), 1000)) log('interrupt: next');
    }
  }

  await different.first().click();
  log('chose different authenticator app');
  await clickIf(page.getByRole('button', { name: /^next$/i }), 8000);
  await page.getByText(/can.t scan (the )?(qr code|image)/i).first().click();
  await page.waitForTimeout(2000);

  const body = await page.locator('body').innerText();
  const m = body.match(/secret key:?\s*([a-z2-7 ]{16,})/i) ?? body.match(/\b([a-z2-7]{4}(?: ?[a-z2-7]{4}){3,})\b/i);
  if (!m) throw new Error('could not read the secret key from the page');
  const seed = m[1].replace(/\s/g, '').toUpperCase();
  writeFileSync(TOTP_OUT, seed, { mode: 0o600 });
  log('seed captured');

  await page.getByRole('button', { name: /^next$/i }).first().click();
  if (authenticator.timeRemaining() < 8) await page.waitForTimeout(9000);
  await page.locator('input[type=text], input[inputmode=numeric]').last().fill(authenticator.generate(seed));
  await page.getByRole('button', { name: /^(next|verify)$/i }).first().click();
  log('code submitted');

  // After a verified code the wizard may jump straight to "Stay signed in?"; both outcomes are success.
  await clickIf(page.getByRole('button', { name: /^(done|next)$/i }), 15000).catch(() => {});
  await clickIf(page.getByRole('button', { name: /^done$/i }), 8000).catch(() => {});
  await page.waitForTimeout(3000);
  log('registration finished');
} catch (e) {
  await page.screenshot({ path: 'register-totp-error.png', fullPage: true }).catch(() => {});
  const text = await page.locator('body').innerText().catch(() => '');
  console.error(`[totp] page: ${text.replace(/\n+/g, ' / ').replace(/([A-Z2-7]{4} ?){4,}/gi, '<redacted>').slice(0, 600)}`);
  console.error(`[totp] failed: ${e.message} (see register-totp-error.png)`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
