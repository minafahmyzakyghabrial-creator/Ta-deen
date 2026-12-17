import { expect, test } from '@fixtures/test';
import type { UserKey } from '@config/index';
import { Page } from '@playwright/test';
import * as fs from 'fs';
import { trackServerActivity } from '@utils/os-waits';
import { explorationRenewalData } from '@data/exploration-renewal.data';
import { ExplorationRenewalFlow } from '@flows/exploration-renewal.flow';
import { RenewalRequestInfoStep } from '@pages/investor/exploration-renewal/RenewalRequestInfoStep';
process.env.TEST_ENV = process.env.PROBE_ENV ?? 'refactor';
test.use({ investorUser: (process.env.PROBE_INVESTOR ?? 'investor2') as UserKey });

/**
 * Probe (never presses "إرسال"): Exploration License renewal ("تجديد رخصة الكشف"), investor side. Dumps go to
 * test-results-probe/exploration-renewal/ (screens, visible fields, server actions).
 *   default        read-only: lists the "طلب جديد" services, opens the renewal wizard, lists / selects PROBE_LICENCE
 *   PROBE_WALK=1   fills step 1 for PROBE_LICENCE and presses Next through the steps — SAVES A DRAFT (step 1 Next)
 *   PROBE_DRAFT=n  opens renewal draft n, Next to PROBE_STEP (0-based; Next SAVES each step it passes) and opens /
 *                  closes, unsaved, every "إضافة" popup of PROBE_BLOCKS (comma-separated data-block names)
 *   $env:PROBE_LICENCE="20260311552"; npx playwright test tests/_explore/exploration-renewal.spec.ts --project=chromium
 */
const OUT = 'test-results-probe/exploration-renewal';
const LICENCE = process.env.PROBE_LICENCE ?? '';
const SERVICE = process.env.PROBE_SERVICE ?? 'تجديد رخصة الكشف';
/** PROBE_NEXT=n: press "التالي" n times (wizard), dumping each screen. Never presses a submit button. */
const NEXT = Number(process.env.PROBE_NEXT ?? 0);

async function dump(page: Page, name: string) {
  fs.mkdirSync(OUT, { recursive: true });
  await page.waitForTimeout(2_000);
  fs.writeFileSync(`${OUT}/${name}.txt`, await page.locator('body').innerText());
  fs.writeFileSync(`${OUT}/${name}.html`, await page.content());
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
  console.log('DUMPED', name, page.url());
}

async function describe(page: Page, label: string) {
  const fields = await page.locator('input:not([type=hidden]), select, textarea, button, [role=combobox], .vscomp-ele').evaluateAll((els) =>
    els
      .filter((e) => e.getClientRects().length > 0)
      .map((e) => {
        const i = e as HTMLInputElement;
        const block = e.closest('[data-block]')?.getAttribute('data-block') ?? '';
        const lbl = i.labels?.[0]?.textContent?.trim() ?? i.placeholder ?? '';
        return `${e.tagName}|${i.type ?? ''}|${e.id}|${block}|${lbl}|${(e.textContent ?? '').trim().slice(0, 50)}|${i.disabled ? 'disabled' : ''}`;
      }),
  );
  fs.writeFileSync(`${OUT}/${label}.fields.txt`, fields.join('\n'));
  console.log(label, '\n' + fields.join('\n'));
}

test('exploration renewal probe (read-only) @explore', async ({ investor }) => {
  test.setTimeout(20 * 60_000);
  const page = investor.page;
  const actions: string[] = [];
  page.on('response', async (r) => {
    if (!r.url().includes('/screenservices/') || r.request().method() !== 'POST') return;
    let body = '';
    try {
      body = JSON.stringify((await r.json()).data).slice(0, 1200);
    } catch {
      /* */
    }
    const line = `${r.status()} ${r.url().split('/screenservices/')[1]} ${body}`;
    actions.push(line);
    console.log('ACTION', line.slice(0, 400));
  });
  page.on('pageerror', (e) => console.log('PAGEERROR', String(e).slice(0, 300)));

  try {
    // PROBE_DRAFT=<n> PROBE_STEP=<i>: open the renewal draft, Next to step i (0-based), dump the popups of PROBE_BLOCKS
    // (comma-separated StepThree_WorkPlan_UIFlow block names) — every popup is opened, described and CLOSED unsaved.
    if (process.env.PROBE_DRAFT) {
      const flow = new ExplorationRenewalFlow(investor, explorationRenewalData());
      await flow.openDraft(process.env.PROBE_DRAFT);
      for (let i = 0; i < Number(process.env.PROBE_STEP ?? 2); i++) await flow.next();
      await trackServerActivity(page).idle(3_000, 120_000);
      await dump(page, `draft-step-${process.env.PROBE_STEP}`);
      for (const block of (process.env.PROBE_BLOCKS ?? '').split(',').filter(Boolean)) {
        const adds = page.locator(`[data-block="${block}"]`).locator('button').filter({ hasText: /^\s*إضافة\s*$/ });
        for (let i = 0; i < (await adds.count()); i++) {
          await adds.nth(i).click();
          const popup = page.getByRole('dialog').filter({ visible: true }).last();
          await expect(popup).toBeVisible();
          await page.waitForTimeout(1_500);
          console.log(`POPUP ${block}[${i}]\n${await popup.ariaSnapshot()}`);
          console.log(`POPUP-FIELDS ${block}[${i}]`, JSON.stringify(await popup.locator('input, select, textarea, button').evaluateAll((els) =>
            els.map((e) => `${e.tagName}|${(e as HTMLInputElement).type}|${e.id}|${(e.textContent ?? '').trim().slice(0, 30)}`))));
          await popup.locator('[class*=close]').first().click().catch(() => page.keyboard.press('Escape'));
          await expect(page.getByRole('dialog').filter({ visible: true })).toHaveCount(0);
        }
      }
      return;
    }
    await investor.requests.open();
    await page.getByRole('button', { name: /طلب جديد/ }).filter({ visible: true }).first().click();
    const dialog = page.getByRole('dialog').last();
    await expect(dialog).toBeVisible();
    await expect.poll(() => dialog.getByRole('combobox').locator('option').count(), { timeout: 60_000 }).toBeGreaterThan(3);
    const services = (await dialog.getByRole('combobox').locator('option').allInnerTexts()).map((t) => t.trim()).filter(Boolean);
    console.log('SERVICES', JSON.stringify(services));
    const service = services.find((s) => s === SERVICE) ?? services.find((s) => /تجديد/.test(s) && /كشف/.test(s));
    console.log('RENEW-LIKE SERVICES', JSON.stringify(services.filter((s) => /تجديد/.test(s))));
    if (!service) {
      await dump(page, '00-services');
      return;
    }
    console.log('SERVICE CHOSEN', service);
    await dialog.getByRole('combobox').selectOption({ label: service });
    await dialog.getByRole('button', { name: 'التالي', exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 60_000 });
    await investor.explorationLicense.expectNewLoaded();
    await trackServerActivity(page).idle(3_000, 120_000);
    console.log('STEPS', JSON.stringify(await investor.explorationLicense.wizard.stepNames()));
    // Expand every accordion section so its fields are dumped too.
    const headers = page.locator('[role=tab] button').filter({ visible: true });
    for (let i = 0; i < (await headers.count()); i++) {
      const h = headers.nth(i);
      if ((await h.getAttribute('aria-expanded')) === 'false') await h.click().catch(() => undefined);
    }
    await trackServerActivity(page).idle(2_000, 60_000);
    console.log('URL', page.url());
    console.log('BLOCKS', JSON.stringify(await page.locator('[data-block]').evaluateAll((els) => [...new Set(els.map((e) => e.getAttribute('data-block')))].slice(0, 120))));
    await dump(page, '01-form');
    await describe(page, 'FIELDS-01');

    // Licence selector (Virtual-Select, as on the transfer form): list the options, select PROBE_LICENCE.
    const vs = page.locator('.vscomp-ele').filter({ visible: true }).first();
    if (!process.env.PROBE_WALK && (await vs.count())) {
      const toggle = vs.locator('.vscomp-toggle-button');
      await toggle.click();
      const boxId = await vs.locator('[aria-controls]').first().getAttribute('aria-controls');
      const options = page.locator(boxId ? `[id="${boxId}"] .vscomp-option` : '.vscomp-option');
      await options.first().waitFor({ state: 'attached', timeout: 30_000 }).catch(() => undefined);
      console.log('LICENCE OPTIONS', JSON.stringify((await options.allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim())));
      const search = page.locator(boxId ? `[id="${boxId}"] input.vscomp-search-input` : 'input.vscomp-search-input').first();
      if (LICENCE && (await search.isVisible().catch(() => false))) {
        await search.fill(LICENCE);
        await page.waitForTimeout(1_500);
        console.log('AFTER SEARCH', JSON.stringify((await options.allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim())));
      }
      const pick = LICENCE ? options.filter({ hasText: LICENCE }).first() : options.first();
      if (await pick.count()) {
        const act = trackServerActivity(page);
        await pick.click();
        await act.idle(2_000, 120_000);
        console.log('LICENCE SELECTED', (await pick.textContent().catch(() => ''))?.trim());
        await dump(page, '02-licence-selected');
        await describe(page, 'FIELDS-02');
      }
    }

    if (process.env.PROBE_WALK) {
      const wizard = investor.explorationLicense.wizard;
      const report = await new RenewalRequestInfoStep(page).fill({ licenseNumber: LICENCE, durationYears: '1' });
      console.log('STEP1 REPORT', JSON.stringify(report));
      for (let n = 1; n <= 9; n++) {
        const change = await wizard.next();
        console.log('NEXT', JSON.stringify(change), 'URL', page.url());
        if (!change.moved) break;
        await trackServerActivity(page).idle(3_000, 150_000);
        await dump(page, `walk-${n + 1}`);
        await describe(page, `WALK-${n + 1}`);
        console.log('BLOCKS', JSON.stringify(await page.locator('[data-block]').evaluateAll((els) => [...new Set(els.map((e) => e.getAttribute('data-block')))].filter((b) => !/^(Layouts|Common|Menu_|Notification|Numbers|Navigation|Utilities|Blocks_Common)/.test(b ?? '')))));
      }
      return;
    }

    for (let n = 1; n <= NEXT; n++) {
      const next = page.getByRole('button', { name: /^التالي$/ }).filter({ visible: true }).first();
      if (!(await next.count())) break;
      const act = trackServerActivity(page);
      await next.click();
      await act.idle(2_000, 120_000);
      await dump(page, `03-after-next-${n}`);
      await describe(page, `FIELDS-03-${n}`);
    }
  } finally {
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(`${OUT}/actions.txt`, actions.join('\n'));
  }
});
