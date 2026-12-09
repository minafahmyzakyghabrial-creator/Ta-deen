import { expect, test } from '@fixtures/test';
import { Page } from '@playwright/test';
import * as fs from 'fs';
import { MultiSelect } from '@components/MultiSelect';
import { Wizard } from '@components/Wizard';
import { trackServerActivity } from '@utils/os-waits';
process.env.TEST_ENV = 'test';
test.use({ investorUser: 'investor2' });

const OUT = 'test-results-probe/bmq';
const LICENCE = process.env.PROBE_LICENCE ?? '20260311535';
const SAVE = !!process.env.PROBE_SAVE; // set → press Next on step 1 (creates the draft)

async function dump(page: Page, name: string) {
  fs.mkdirSync(OUT, { recursive: true });
  await page.waitForTimeout(2_000);
  fs.writeFileSync(`${OUT}/${name}.txt`, await page.locator('body').innerText());
  fs.writeFileSync(`${OUT}/${name}.html`, await page.content());
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
  const fields = await page.locator('select, input, textarea, [role=combobox]').evaluateAll((els) =>
    els
      .filter((e) => (e as HTMLElement).getClientRects().length)
      .map((e) => {
        const el = e as HTMLInputElement & HTMLSelectElement;
        const opts = el.tagName === 'SELECT' ? Array.from(el.options).map((o) => o.text.trim()).slice(0, 15).join('|') : '';
        return `${el.tagName} id=${el.id} type=${el.type ?? ''} disabled=${el.disabled} block=${e.closest('[data-block]')?.getAttribute('data-block')} ${opts}`;
      }),
  );
  const blocks = await page.locator('[data-block]').evaluateAll((els) => [...new Set(els.map((e) => e.getAttribute('data-block')))].filter((b) => /Step|BMQ|License|Licence/i.test(b ?? '')));
  fs.writeFileSync(`${OUT}/${name}.fields.txt`, fields.join('\n') + '\n\nBLOCKS\n' + blocks.join('\n'));
  console.log('DUMPED', name, page.url(), '\n' + fields.join('\n'));
}

function logActions(page: Page) {
  page.on('response', async (r) => {
    if (!r.url().includes('/screenservices/') || r.request().method() !== 'POST') return;
    const action = r.url().split('/').pop() ?? '';
    if (/^DataAction|^ActionGet/.test(action) && !/Save|Submit|Check|Valid/i.test(action)) return;
    let body = '';
    try { body = JSON.stringify((await r.json()).data).slice(0, 400); } catch { /* */ }
    console.log('ACTION', r.status(), action, body);
  });
}

// Probe: BMQ map on an existing draft (PROBE_REQUEST): step 2 → "انظر على الخريطة" → frames, buttons, headings.
test('bmq map probe', async ({ investor }) => {
  test.skip(!process.env.PROBE_REQUEST, 'needs PROBE_REQUEST');
  test.setTimeout(20 * 60_000);
  const page = investor.page;
  const wizard = new Wizard(page);
  logActions(page);
  await investor.requests.open();
  await investor.requests.rowAction(process.env.PROBE_REQUEST!, 'تعديل');
  await page.waitForURL(/New_BMQ_Request/, { timeout: 150_000 });
  await expect(wizard.nextButton).toBeVisible({ timeout: 150_000 });
  await trackServerActivity(page).idle(1_000, 120_000);
  if ((await wizard.activeIndex()) === 0) console.log('NEXT', JSON.stringify(await wizard.next()));
  await trackServerActivity(page).idle(1_500, 120_000);
  console.log('FRAMES before', JSON.stringify(page.frames().map((f) => f.url())));
  await page.getByRole('button', { name: 'انظر على الخريطة' }).click();
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(10_000);
    for (const f of page.frames().filter((f) => f !== page.mainFrame())) {
      const buttons = await f.locator('button, input[type=button], input[type=submit], a.btn').evaluateAll((els) => els.map((e) => `${e.tagName}#${e.id} "${(e.textContent || (e as HTMLInputElement).value || '').trim()}" disabled=${(e as HTMLButtonElement).disabled} visible=${!!e.getClientRects().length}`)).catch((e) => [String(e)]);
      const headings = await f.locator('h1,h2,h3,h4,.swal2-title,.modal-title').allInnerTexts().catch(() => []);
      console.log(`T+${(i + 1) * 10}s FRAME ${f.url().slice(0, 140)}\n  BUTTONS ${JSON.stringify(buttons)}\n  HEADINGS ${JSON.stringify(headings)}`);
    }
  }
  await dump(page, 'map');
});

// Probe: draft PROBE_REQUEST → Next to PROBE_STEP (index) → outerHTML around PROBE_LABEL.
test('bmq html probe', async ({ investor }) => {
  test.skip(!process.env.PROBE_REQUEST || !process.env.PROBE_LABEL, 'needs PROBE_REQUEST and PROBE_LABEL');
  test.setTimeout(20 * 60_000);
  const page = investor.page;
  const wizard = new Wizard(page);
  await investor.requests.open();
  await investor.requests.rowAction(process.env.PROBE_REQUEST!, 'تعديل');
  await page.waitForURL(/New_BMQ_Request/, { timeout: 150_000 });
  await expect(wizard.nextButton).toBeVisible({ timeout: 150_000 });
  await trackServerActivity(page).idle(1_000, 120_000);
  const target = Number(process.env.PROBE_STEP ?? '3');
  while ((await wizard.activeIndex()) < target) {
    const change = await wizard.next();
    console.log('NEXT', JSON.stringify(change));
    if (!change.moved) break;
    await trackServerActivity(page).idle(1_500, 120_000);
  }
  const boxes = page.locator('[data-block^="BMQ_Steps"] input[type=checkbox]:not(:checked)').filter({ visible: true });
  for (let n = await boxes.count(); n > 0; n--) {
    await boxes.first().check({ force: true });
    await trackServerActivity(page).idle(800);
    const ok = page.getByRole('dialog').filter({ visible: true }).getByRole('button', { name: /^\s*(حسنا|حسناً)\s*$/ });
    if (await ok.count()) await ok.first().click();
  }
  await page.waitForTimeout(2_000);
  console.log('TEXT HAS LABEL', (await page.locator('body').innerText()).includes(process.env.PROBE_LABEL!));
  const html = await page.evaluate((wanted) => {
    const norm = (s: string) => s.replace(/\*/g, '').replace(/\s+/g, ' ').trim();
    const labels = Array.from(document.querySelectorAll('*')).filter(
      (e) => norm(e.textContent ?? '') === norm(wanted) && !Array.from(e.children).some((c) => norm(c.textContent ?? '') === norm(wanted)),
    );
    return labels.slice(0, 2).map((l) => {
      let n: Element = l;
      for (let k = 0; k < 4 && n.parentElement; k++) n = n.parentElement;
      return n.outerHTML.replace(/\s(style|class)="[^"]*"/g, '').slice(0, 6000);
    });
  }, process.env.PROBE_LABEL!);
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(`${OUT}/label-html.txt`, html.join('\n\n=====\n\n'));
  console.log('LABEL MATCHES', html.length);
});

// Probe: BMQ ("إصدار رخصة محجر مواد بناء") wizard step 1. Saves (creates a draft) only with PROBE_SAVE=1.
test('bmq probe', async ({ investor }) => {
  test.setTimeout(30 * 60_000);
  const page = investor.page;
  const wizard = new Wizard(page);
  logActions(page);
  await investor.requests.open();
  await investor.requests.startNewRequest('إصدار رخصة محجر مواد بناء');
  await page.waitForURL(/New_BMQ_Request/, { timeout: 150_000 });
  await expect(wizard.nextButton).toBeVisible({ timeout: 150_000 });
  await trackServerActivity(page).idle(1_000, 120_000);
  console.log('STEPS', JSON.stringify(await wizard.stepNames()), 'ACTIVE', await wizard.activeIndex());
  await dump(page, 's1-initial');

  let activity = trackServerActivity(page);
  await page.getByRole('radio', { name: 'خارج المجمعات التعدينية', exact: true }).check({ force: true });
  await activity.idle(1_000);
  await dump(page, 's1-after-radio');

  const licence = page.locator('select').filter({ has: page.locator('option', { hasText: LICENCE }) }).first();
  await expect(licence).toBeVisible({ timeout: 60_000 });
  console.log('LICENCE select id', await licence.getAttribute('id'));
  activity = trackServerActivity(page);
  await licence.selectOption({ label: LICENCE });
  await activity.idle(1_500);
  await dump(page, 's1-after-licence');

  const duration = page.getByRole('combobox', { name: /مدة الرخصة/ });
  console.log('DURATION disabled', await duration.isDisabled(), 'id', await duration.getAttribute('id'));
  if (await duration.isEnabled()) await duration.selectOption({ label: '5' });
  const mineralsBox = page.locator('[data-block="Common.Minerals_DD"] [role=combobox], [data-block="Interaction.DropdownTags"] [role=combobox]').first();
  if (await mineralsBox.count()) {
    const minerals = new MultiSelect(mineralsBox);
    console.log('MINERAL OPTIONS', JSON.stringify((await minerals.options()).slice(0, 40)), 'SELECTED', await minerals.selected());
    if (!(await minerals.selected()).length) console.log('MINERAL PICKED', await minerals.select());
  } else console.log('NO Common.Minerals_DD block');
  await trackServerActivity(page).idle(1_000);
  await dump(page, 's1-filled');

  if (SAVE) {
    const change = await wizard.next();
    console.log('NEXT', JSON.stringify(change));
    await trackServerActivity(page).idle(1_500, 120_000);
    await dump(page, 's2-initial');
    // The location radios / buttons of step 2
    console.log('S2 RADIOS', JSON.stringify(await page.getByRole('radio').evaluateAll((els) => els.map((e) => `${e.id} checked=${(e as HTMLInputElement).checked} ${e.closest('label, div')?.textContent?.trim().slice(0, 60)}`))));
    console.log('S2 BUTTONS', JSON.stringify(await page.getByRole('button').filter({ visible: true }).allInnerTexts()));
  }
});
