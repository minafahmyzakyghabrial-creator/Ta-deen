import { test } from '@fixtures/test';
import type { UserKey } from '@config/index';
import { LicensesPage } from '@pages/investor/LicensesPage';

/**
 * READ-ONLY probe: where does a completed request show its issued licence number?
 * Searches the investor Requests list for PROBE_REQUEST and prints every server response that holds a licence-like
 * number (2026xxxxxxx), plus the row's cells and the actions it offers.
 *
 *   $env:PROBE_ENV="refactor"; $env:PROBE_REQUEST="78773"; npx playwright test tests/_explore/request-licence-number.spec.ts --project=chromium
 */
process.env.TEST_ENV = process.env.PROBE_ENV ?? 'refactor';
test.use({ investorUser: (process.env.PROBE_INVESTOR ?? 'investor2') as UserKey });

test('probe: licence number of a completed request', async ({ investor }) => {
  test.setTimeout(10 * 60_000);
  const request = process.env.PROBE_REQUEST ?? '';
  const page = investor.page;
  page.on('response', async (r) => {
    if (r.request().method() !== 'POST' || !r.url().includes('/screenservices/')) return;
    const body = await r.text().catch(() => '');
    if (/20\d{9}/.test(body)) console.log('ACTION', r.url().split('/screenservices/')[1], body.slice(0, 3000));
  });
  await investor.requests.open();
  const row = await investor.requests.find(request);
  console.log('ROW', (await row.innerText()).replace(/\s+/g, ' '));
  console.log('HEADERS', JSON.stringify(await row.locator('td').evaluateAll((tds) => tds.map((td) => td.getAttribute('data-header')))));
  await page.waitForTimeout(2_000);

  // Licence list: does its data carry the request number that issued each licence?
  console.log('--- LICENCES');
  page.removeAllListeners('response');
  page.on('response', async (r) => {
    if (r.request().method() !== 'POST' || !r.url().includes('/screenservices/')) return;
    const body = await r.text().catch(() => '');
    if (/License/i.test(r.url()) || body.includes(request)) console.log('LACTION', r.url().split('/screenservices/')[1], body.slice(0, 4000));
  });
  await new LicensesPage(page).open();
  await page.waitForTimeout(5_000);
  const rows = page.locator('table').filter({ visible: true }).first().locator('tbody tr');
  console.log('LHEADERS', JSON.stringify(await page.locator('table').filter({ visible: true }).first().locator('th').allInnerTexts()));
  for (const text of (await rows.allInnerTexts()).slice(0, 8)) console.log('LROW', text.replace(/\s+/g, ' '));
});
