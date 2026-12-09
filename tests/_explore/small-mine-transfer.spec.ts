import { expect, test } from '@fixtures/test';
import { Page } from '@playwright/test';
import * as fs from 'fs';
import { trackServerActivity } from '@utils/os-waits';
process.env.TEST_ENV = 'test';
test.use({ investorUser: 'investor2' });

/**
 * READ-ONLY probe (never submits): small mine licence transfer, transferor side.
 * Lists the "طلب جديد" services, opens the transfer service, selects the licence, inquires the transferee CR,
 * and dumps every screen + the server actions it fires.
 *   PROBE_LICENCE=20260610086 PROBE_CR=1010250838 npx playwright test tests/_explore/small-mine-transfer.spec.ts
 */
const OUT = 'test-results-probe/msm-transfer';
const LICENCE = process.env.PROBE_LICENCE ?? '20260610086';
const CR = process.env.PROBE_CR ?? '1010250838';
const SERVICE = process.env.PROBE_SERVICE ?? '';

async function dump(page: Page, name: string) {
  fs.mkdirSync(OUT, { recursive: true });
  await page.waitForTimeout(2_000);
  fs.writeFileSync(`${OUT}/${name}.txt`, await page.locator('body').innerText());
  fs.writeFileSync(`${OUT}/${name}.html`, await page.content());
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
  console.log('DUMPED', name, page.url());
}

test('small mine transfer probe (read-only)', async ({ investor }) => {
  test.setTimeout(20 * 60_000);
  const page = investor.page;
  page.on('response', async (r) => {
    if (!r.url().includes('/screenservices/') || r.request().method() !== 'POST') return;
    let body = '';
    try {
      const data = (await r.json()).data;
      // Full detail for the calls that decide eligibility / list the licences.
      if (/Get_Licenses2/.test(r.url())) body = JSON.stringify(data?.List?.List?.map((l: { License: { LicenseNumber: string } }) => l.License.LicenseNumber));
      else if (/Get_Doc|Validat|Eligib|Company|CR/i.test(r.url())) body = JSON.stringify(data).slice(0, 1500);
      else body = JSON.stringify(data).slice(0, 300);
    } catch { /* */ }
    console.log('ACTION', r.status(), r.url().split('/screenservices/')[1], body);
  });

  await investor.requests.open();
  await page.getByRole('button', { name: /طلب جديد/ }).filter({ visible: true }).first().click();
  const dialog = page.getByRole('dialog').last();
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.getByRole('combobox').locator('option').count(), { timeout: 60_000 }).toBeGreaterThan(5);
  const services = (await dialog.getByRole('combobox').locator('option').allInnerTexts()).map((t) => t.trim()).filter(Boolean);
  console.log('SERVICES', JSON.stringify(services));
  const service = SERVICE || services.find((s) => /تحويل/.test(s) && /منجم صغير|المنجم الصغير|منجم/.test(s));
  console.log('TRANSFER-LIKE SERVICES', JSON.stringify(services.filter((s) => /تحويل|نقل|تنازل/.test(s))));
  if (!service) { await dump(page, '00-services'); return; }
  console.log('SERVICE CHOSEN', service);
  await dialog.getByRole('combobox').selectOption({ label: service });
  await dialog.getByRole('button', { name: 'التالي', exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });
  page.on('pageerror', (e) => console.log('PAGEERROR', String(e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 300)); });
  await page.waitForURL(/TransferMiningRequestDetail|Transfer/i, { timeout: 120_000 });
  // The MiningLicense module renders an empty shell first (cold module load) — wait for real content, reload once.
  const content = page.locator('[data-block]').first();
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (await content.waitFor({ state: 'attached', timeout: 180_000 }).then(() => true, () => false)) break;
    console.log('STILL BLANK after 3 min — reload', attempt);
    if (attempt === 1) await page.reload();
  }
  await trackServerActivity(page).idle(2_000, 120_000);
  console.log('URL', page.url());
  console.log('BLOCKS', JSON.stringify(await page.locator('[data-block]').evaluateAll((els) => [...new Set(els.map((e) => e.getAttribute('data-block')))].slice(0, 80))));
  await dump(page, '01-form');
  const describe = async (label: string) =>
    console.log(label, JSON.stringify(await page.locator('input:not([type=hidden]), select, textarea, button, [role=combobox]').evaluateAll((els) =>
      els.filter((e) => e.getClientRects().length > 0).map((e) => {
        const i = e as HTMLInputElement;
        const lbl = (e.closest('[data-block]')?.getAttribute('data-block') ?? '') + ' :: ' + (i.labels?.[0]?.textContent?.trim() ?? i.placeholder ?? '');
        return `${e.tagName}|${i.type ?? ''}|${e.id}|${lbl}|${(e.textContent ?? '').trim().slice(0, 40)}|${i.disabled ? 'disabled' : ''}`;
      }))));
  await describe('FIELDS-01');

  // Licence selector — Virtual-Select (exploration transfer) or a plain <select>.
  // Small mine transfer: Virtual-Select inside block DropdownFilters.Licenses_DD_Mining_License_Transferer.
  const msmVs = page.locator('[data-block="DropdownFilters.Licenses_DD_Mining_License_Transferer"] .vscomp-ele-wrapper').first();
  if (await msmVs.count()) {
    const box = page.locator('.vscomp-dropbox-container').filter({ visible: true }).last();
    // Options can render after the first open (Get_Licenses2 still loading) — reopen until they show.
    for (let attempt = 1; attempt <= 6; attempt++) {
      await trackServerActivity(page).idle(1_500, 60_000).catch(() => undefined);
      await msmVs.click();
      if (await box.locator('.vscomp-option').first().waitFor({ timeout: 10_000 }).then(() => true, () => false)) break;
      console.log('NO LICENCE OPTIONS YET — reopen', attempt);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(3_000);
    }
    console.log('LICENCE OPTIONS (msm)', JSON.stringify((await box.locator('.vscomp-option').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())));
    const search = box.locator('input.vscomp-search-input').or(page.getByPlaceholder('البحث...')).first();
    if (await search.isVisible()) await search.fill(LICENCE);
    await page.waitForTimeout(1_000);
    const option = box.locator('.vscomp-option').filter({ hasText: LICENCE });
    const vsHost = page.locator('[data-block="DropdownFilters.Licenses_DD_Mining_License_Transferer"] .vscomp-ele').first();
    // The dropbox is moved out of the block (pop-comp-wrapper) — find it via the wrapper's aria-controls.
    const dropboxId = await msmVs.getAttribute('aria-controls');
    const allOptions = page.locator(`[id="${dropboxId}"] .vscomp-option`);
    const hidden = allOptions.filter({ hasText: LICENCE }).first();
    if (!(await option.count()) && (await hidden.count())) {
      // Dropbox never becomes visible on TEST — set the value through the Virtual-Select API (fires the same change).
      const value = await hidden.getAttribute('data-value');
      console.log('LICENCE OPTIONS (hidden DOM)', JSON.stringify((await allOptions.allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim())));
      await page.keyboard.press('Escape');
      const act = trackServerActivity(page);
      await vsHost.evaluate((el, v) => (el as unknown as { setValue: (v: string) => void }).setValue(v as string), value);
      await act.idle(2_000, 120_000);
      console.log('LICENCE SELECTED (setValue)', LICENCE, value);
    } else if (await option.count()) {
      const act = trackServerActivity(page);
      await option.first().click();
      await act.idle(2_000, 120_000);
      console.log('LICENCE SELECTED', LICENCE);
    } else console.log('LICENCE NOT OFFERED', LICENCE, 'after search:', JSON.stringify(await box.locator('.vscomp-option').allInnerTexts()));
  }
  const vs = page.locator('[id$="DropdownSearch_LicenseId"]').getByRole('combobox');
  const sel = page.locator('select[id*="License" i]');
  if (await vs.count()) {
    await vs.locator('.vscomp-toggle-button').click();
    const box = page.locator(`[id="${await vs.getAttribute('aria-controls')}"]`);
    await box.locator('.vscomp-option').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
    console.log('LICENCE OPTIONS (virtual-select)', JSON.stringify(await box.locator('.vscomp-option').allInnerTexts()));
    const search = box.locator('input.vscomp-search-input');
    if (await search.isVisible()) await search.fill(LICENCE);
    const option = box.locator('.vscomp-option').filter({ hasText: LICENCE });
    if (await option.count()) {
      const act = trackServerActivity(page);
      await option.first().click();
      await act.idle(1_500);
      console.log('LICENCE SELECTED', LICENCE);
    } else console.log('LICENCE NOT OFFERED', LICENCE);
  } else if (await sel.count()) {
    for (const s of await sel.all()) console.log('SELECT', await s.getAttribute('id'), JSON.stringify(await s.locator('option').allInnerTexts()));
    const target = sel.filter({ has: page.locator('option', { hasText: LICENCE }) }).first();
    if (await target.count()) {
      const act = trackServerActivity(page);
      const label = (await target.locator('option', { hasText: LICENCE }).first().innerText()).trim();
      await target.selectOption({ label });
      await act.idle(1_500);
      console.log('LICENCE SELECTED', label);
    } else console.log('LICENCE NOT OFFERED', LICENCE);
  } else if (!(await msmVs.count())) console.log('NO LICENCE SELECTOR FOUND');
  // Expand every accordion (eligibility etc.) so its text is in the dump.
  for (const t of await page.locator('[id$="TitleWrapper"]').filter({ visible: true }).all()) {
    if ((await t.getAttribute('aria-expanded')) === 'false') await t.click().catch(() => undefined);
  }
  await page.waitForTimeout(1_500);
  console.log('STEP1 TEXT', (await page.locator('[data-block="Transfer_MiningLicense.Transfer_Step_1"]').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 3000));
  console.log('WIZARD STEPS', JSON.stringify((await page.locator('[data-block="Navigation.WizardItem"]').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())));
  await dump(page, '02-licence');
  await describe('FIELDS-02');

  if (process.env.PROBE_ADVANCE === '1') {
    // Step 1 → 2 (creates/saves the draft request). User approved on 2026-12-03.
    const next = page.locator('button[id$="submitbtn2"]').or(page.locator('button').filter({ hasText: /^\s*التالي\s*$/ })).filter({ visible: true }).first();
    console.log('STEP1 VERDICT', (await page.locator('[data-block="Transfer_MiningLicense.Transfer_Step_1"]').innerText()).match(/الأهلية\s+(\S+(?: \S+)?)/)?.[1]);
    await expect(next).toBeEnabled({ timeout: 30_000 });
    const act = trackServerActivity(page);
    await next.click();
    await act.idle(2_000, 120_000);
    await page.waitForTimeout(3_000);
    console.log('AFTER NEXT URL', page.url());
    console.log('WIZARD STEPS (after next)', JSON.stringify(await page.locator('[data-block="Navigation.WizardItem"]').evaluateAll((els) => els.map((e) => `${(e.textContent ?? '').replace(/\s+/g, ' ').trim()}|${e.className}`))));
    for (const t of await page.locator('[id$="TitleWrapper"]').filter({ visible: true }).all()) {
      if ((await t.getAttribute('aria-expanded')) === 'false') await t.click().catch(() => undefined);
    }
    console.log('STEP2 TEXT', (await page.locator('main, .main-content, body').first().innerText()).replace(/\s+/g, ' ').slice(0, 4000));
    console.log('FEEDBACK', JSON.stringify(await page.locator('.feedback-message, [class*="feedback"]').allInnerTexts()));
    await dump(page, '04-step2');
    await describe('FIELDS-04');

    // Step 2: transferee CR → company name auto-fills; declaration; reason → التالي (step 3 = الدفعة). Never pays/submits.
    const crField = page.locator('input[id$="Input_TextVar"]');
    let act2 = trackServerActivity(page);
    await crField.fill(CR);
    await crField.press('Tab');
    await act2.idle(2_000, 120_000);
    const companyName = page.locator('input[id$="Input_Transferee_CompanyName"]');
    await expect.poll(() => companyName.inputValue(), { timeout: 60_000 }).not.toBe('').catch(() => undefined);
    console.log('TRANSFEREE NAME', JSON.stringify(await companyName.inputValue()));
    console.log('FEEDBACK after CR', JSON.stringify(await page.locator('.feedback-message, [class*="feedback"], .validation-message, span.text-error, [class*="error"]').filter({ visible: true }).allInnerTexts()));
    await page.locator('input[id$="Step2_Approve_Trans_Process"]').check();
    act2 = trackServerActivity(page);
    await page.locator('select[id$="Dropdown2"]').selectOption({ label: process.env.PROBE_REASON ?? 'بيع الترخيص' });
    await act2.idle(1_500, 60_000);
    await dump(page, '05-step2-filled');
    await describe('FIELDS-05');
    const next2 = page.locator('button[id$="submitbtn2"]').filter({ visible: true }).first();
    act2 = trackServerActivity(page);
    await next2.click();
    await act2.idle(2_000, 120_000);
    await page.waitForTimeout(3_000);
    console.log('AFTER NEXT2 URL', page.url());
    console.log('FEEDBACK after next2', JSON.stringify(await page.locator('.feedback-message, [class*="feedback"]').filter({ visible: true }).allInnerTexts()));
    console.log('STEP3 TEXT', (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 4000));
    await dump(page, '06-step3');
    await describe('FIELDS-06');
  }
  const crInput = page.locator('input[id$="CRInput"], input[id*="CR" i]:not([type=hidden])').first();
  if (await crInput.count()) {
    await crInput.fill(CR);
    const inquire = page.locator('button[id$="-Inquire"]').or(page.getByRole('button', { name: 'استعلام', exact: true })).first();
    const act = trackServerActivity(page);
    await inquire.click();
    await act.idle(1_500);
    console.log('CR INQUIRED', CR);
  } else console.log('NO CR INPUT (CRInput) — inputs:', JSON.stringify(await page.locator('input:not([type=hidden])').evaluateAll((els) => els.map((e) => `${e.id}|${(e as HTMLInputElement).type}|${(e as HTMLInputElement).placeholder}`))));
  await dump(page, '03-after-cr');
  await describe('FIELDS-03');
  console.log('BUTTONS', JSON.stringify(await page.getByRole('button').filter({ visible: true }).evaluateAll((els) => els.map((e) => `${e.id}|${e.textContent?.trim()}|${(e as HTMLButtonElement).disabled}`))));
  console.log('UPLOADS', JSON.stringify(await page.locator('input[type=file]').evaluateAll((els) => els.map((e) => e.id))));
  console.log('CHECKBOXES', JSON.stringify(await page.locator('input[type=checkbox]').evaluateAll((els) => els.map((e) => `${e.id}|${(e.closest('label,div')?.textContent ?? '').trim().slice(0, 80)}`))));
  // Never submit: cancel out if a cancel button exists.
});
