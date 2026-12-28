import { expect, test } from '@fixtures/test';
import { Page } from '@playwright/test';
import * as fs from 'fs';
import { trackServerActivity } from '@utils/os-waits';
process.env.TEST_ENV = process.env.PROBE_ENV ?? 'refactor';
test.use({ investorUser: (process.env.PROBE_INVESTOR as 'investor2') ?? 'investor2' });

const OUT = 'test-results-probe/services';
const SERVICE = process.env.PROBE_SERVICE ?? 'إصدار رخصة فائض خام';

/** Headed runs: keep each screen open this long so it can be watched (PROBE_HOLD_MS). */
const HOLD = Number(process.env.PROBE_HOLD_MS ?? '0');

async function dump(page: Page, name: string) {
  fs.mkdirSync(OUT, { recursive: true });
  await page.waitForTimeout(2_000);
  if (HOLD) await page.waitForTimeout(HOLD);
  fs.writeFileSync(`${OUT}/${name}.txt`, await page.locator('body').innerText());
  fs.writeFileSync(`${OUT}/${name}.html`, await page.content());
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
  const clickables = await page.locator('a, button, [role=tab], [role=button], [role=link]').evaluateAll((els) =>
    els
      .filter((e) => (e as HTMLElement).getClientRects().length)
      .map((e) => `${e.tagName} "${(e.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 70)}" href=${(e as HTMLAnchorElement).getAttribute('href') ?? ''}`)
      .filter((s) => !/""/.test(s)),
  );
  const fields = await page.locator('select, input:not([type=hidden]), [role=combobox]').evaluateAll((els) =>
    els.filter((e) => (e as HTMLElement).getClientRects().length).map((e) => `${e.tagName} id=${e.id} placeholder=${(e as HTMLInputElement).placeholder ?? ''}`),
  );
  fs.writeFileSync(`${OUT}/${name}.clickables.txt`, clickables.join('\n') + '\n\nFIELDS\n' + fields.join('\n'));
  console.log('DUMPED', name, page.url(), '\nFIELDS ' + fields.join(' | '));
}

// Probe: Requests still has "طلب جديد"? Side menu "الخدمات" → services screen → one service → what opens. Read only.
test('services probe', async ({ investor }) => {
  test.setTimeout(15 * 60_000);
  const page = investor.page;
  await investor.requests.open();
  const newRequest = page.getByRole('button', { name: /طلب جديد/ }).filter({ visible: true });
  console.log('REQUESTS "طلب جديد" buttons:', await newRequest.count());

  const menu = page.getByRole('link', { name: /^\s*الخدمات\s*$/ }).or(page.getByText(/^\s*الخدمات\s*$/)).filter({ visible: true }).first();
  await expect(menu).toBeVisible({ timeout: 60_000 });
  console.log('MENU ITEM', await menu.evaluate((e) => `${e.tagName} href=${e.getAttribute('href') ?? e.closest('a')?.getAttribute('href') ?? ''}`));
  await menu.click();
  await page.waitForLoadState('domcontentloaded');
  await expect.poll(async () => (await page.locator('body').innerText()).includes(SERVICE.split(' ').slice(-1)[0]), { timeout: 120_000, intervals: [2_000] }).toBe(true).catch(() => undefined);
  await trackServerActivity(page).idle(1_500, 90_000).catch(() => undefined);
  await dump(page, 'services');

  const card = page.getByText(SERVICE, { exact: true }).filter({ visible: true }).first();
  console.log('SERVICE TEXT matches', await page.getByText(SERVICE, { exact: true }).count());
  if (!(await card.count())) return;
  console.log('CARD HTML', await card.evaluate((e) => {
    let n: Element = e;
    for (let k = 0; k < 4 && n.parentElement; k++) n = n.parentElement;
    return n.outerHTML.replace(/\s(style|class)="[^"]*"/g, '').slice(0, 2500);
  }));
  await card.click();
  await page.waitForTimeout(4_000);
  await trackServerActivity(page).idle(1_500, 90_000).catch(() => undefined);
  await dump(page, 'service-opened');
  console.log('DIALOGS', JSON.stringify(await page.getByRole('dialog').filter({ visible: true }).allInnerTexts()));
});

/** Every service the tests start (from the data files and specs). */
const ALL_SERVICES = [
  'إصدار رخصة كشف',
  'تجديد رخصة الكشف',
  'تحويل رخصة الكشف',
  'إصدار رخصة محجر مواد بناء',
  'إصدار رخصة تعدين',
  'إصدار رخصة منجم صغير',
  'تحويل رخصة منجم صغير',
  'إصدار رخصة فائض خام',
  'تمديد رخصة فائض خام',
  'إصدار رخصة مواد بناء للمشاريع العامة خارج نطاق المشروع',
  'تمديد رخصة مواد بناء للمشاريع العامة خارج نطاق المشروع',
];

// Probe: RequestsPage.startNewRequest (now through "الخدمات") for every service — which page opens. Nothing is saved.
test('start every service', async ({ investor }) => {
  test.skip(!process.env.PROBE_ALL, 'needs PROBE_ALL');
  test.setTimeout(40 * 60_000);
  const page = investor.page;
  const results: string[] = [];
  for (const service of (process.env.PROBE_ONLY?.split(',') ?? ALL_SERVICES)) {
    try {
      // A wizard page has no side menu: back to the portal home first (as ApprovalWorkflow.investorHome does).
      await page.goto(new URL('Redirect', investor.requests.urls.appBaseUrl).toString());
      await investor.requests.open();
      await investor.requests.startNewRequest(service);
      await page.waitForURL((u) => !/\/MiningPortal\/(Services|Requests)/i.test(u.pathname), { timeout: 150_000 });
      await page.waitForLoadState('load').catch(() => undefined);
      await page.waitForTimeout(3_000); // some wizards redirect once more
      const dialog = (await page.getByRole('dialog').filter({ visible: true }).allInnerTexts()).join(' | ').replace(/\s+/g, ' ').slice(0, 120);
      results.push(`OK   ${service} → ${page.url().replace(/^https?:\/\/[^/]+/, '')}${dialog ? `  [dialog: ${dialog}]` : ''}`);
      if (HOLD) await page.waitForTimeout(Math.min(HOLD, 8_000));
    } catch (e) {
      results.push(`FAIL ${service} → ${String(e).split('\n')[0].slice(0, 200)}`);
      await page.screenshot({ path: `${OUT}/fail-${results.length}.png` }).catch(() => undefined);
    }
    console.log(results.at(-1));
  }
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(`${OUT}/start-every-service.txt`, results.join('\n'));
  expect(results.filter((r) => r.startsWith('FAIL')), 'services that did not start').toEqual([]);
});

// Probe: which elements are "الخدمات" on the Requests screen (role link / text), their boxes and accessible names.
test('services menu diag', async ({ investor }) => {
  test.skip(!process.env.PROBE_DIAG, 'needs PROBE_DIAG');
  const page = investor.page;
  await investor.requests.open();
  const info = await page.evaluate(() =>
    Array.from(document.querySelectorAll('a, span, div, li'))
      .filter((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim() === 'الخدمات' && !Array.from(e.children).some((c) => (c.textContent ?? '').trim() === 'الخدمات'))
      .map((e) => {
        const r = e.getBoundingClientRect();
        const a = e.closest('a');
        return `${e.tagName}#${e.id} class=${e.className} box=${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)}x${Math.round(r.height)} inA=${!!a} aId=${a?.id} aClass=${a?.className} aria=${a?.getAttribute('aria-label') ?? ''}`;
      }),
  );
  console.log('TEXT ELEMENTS\n' + info.join('\n'));
  const links = page.getByRole('link', { name: 'الخدمات', exact: true });
  console.log('ROLE LINK exact count', await links.count(), 'visible', await links.filter({ visible: true }).count());
  const linksLoose = page.getByRole('link', { name: /الخدمات/ });
  console.log('ROLE LINK loose', JSON.stringify(await linksLoose.evaluateAll((els) => els.map((e) => `${e.id} "${(e.textContent ?? '').trim().slice(0, 40)}" w=${e.getBoundingClientRect().width}`))));
});
