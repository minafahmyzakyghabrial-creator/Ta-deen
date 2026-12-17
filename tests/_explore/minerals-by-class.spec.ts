import { test } from '@fixtures/test';
import type { UserKey } from '@config/index';
import { MultiSelect } from '@components/MultiSelect';
import { trackServerActivity } from '@utils/os-waits';

/**
 * READ-ONLY probe: the minerals ("المعادن") offered for each licence class on the new exploration licence wizard.
 * Opens a new request (step 1 is never saved — no Next), picks each class and lists the minerals. Prints
 * "MINERALS <class> [...]" and the server response that loaded them.
 *
 *   $env:PROBE_ENV="refactor"; npx playwright test tests/_explore/minerals-by-class.spec.ts --project=chromium
 */
process.env.TEST_ENV = process.env.PROBE_ENV ?? 'refactor';
test.use({ investorUser: (process.env.PROBE_INVESTOR ?? 'investor2') as UserKey });

test('probe: minerals per licence class', async ({ investor }) => {
  test.setTimeout(10 * 60_000);
  const page = investor.page;
  page.on('response', async (r) => {
    if (r.request().method() !== 'POST' || !/Mineral/i.test(r.url())) return;
    console.log('ACTION', r.url().split('/screenservices/')[1], (await r.text().catch(() => '')).slice(0, 4000));
  });
  await investor.requests.open();
  await investor.requests.startNewRequest('إصدار رخصة كشف');
  await investor.explorationLicense.expectNewLoaded();
  const category = new MultiSelect(page.getByRole('combobox', { name: 'Select an option' }).filter({ visible: true }).first());
  const minerals = new MultiSelect(page.getByRole('combobox', { name: 'Select one or more options' }).filter({ visible: true }).first());
  for (const cls of (process.env.PROBE_CLASSES ?? 'ب,ج').split(',')) {
    const loading = trackServerActivity(page);
    await category.select([cls]);
    await loading.idle();
    console.log('MINERALS', cls, JSON.stringify(await minerals.options().catch((e) => [`(error: ${e.message})`])));
  }
});
