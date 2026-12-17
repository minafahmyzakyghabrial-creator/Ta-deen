import fs from 'fs';
import path from 'path';
import { expect, Frame, Locator, Page } from '@playwright/test';
import { BasePage } from '@pages/BasePage';
import { Wizard } from '@components/Wizard';
import { MultiSelect } from '@components/MultiSelect';
import { SURPLUS_LOCATION_TYPES, SurplusLicenseData, SurplusLocationType } from '@data/surplus-license.data';
import { pickDate } from '@utils/field-helper';
import { generateKml } from '@utils/kml-generator';
import { createLogger } from '@utils/logger';
import { trackServerActivity } from '@utils/os-waits';
import { splitRules, WizardValidationError } from '@utils/validation';

const log = createLogger('Surplus');

export interface SurplusLocationAttempt {
  readonly attempt: number;
  readonly centre: string;
  readonly result: string;
}

export class NoLocationAcceptedError extends Error {}

/** "إرسال" refused a location the map had accepted. */
export class LocationRefusedAtSubmitError extends WizardValidationError {}
const SUBMIT_LOCATION_ERROR = /يتعلق بالموقع|إحداثيات الخريطة/;
/** Map verdicts that mean "try another location". */
const MAP_REFUSAL = /تقاطع|خطأ|غير مسموح|تجاوز|غير صالح|Error/;

/**
 * "إصدار رخصة فائض خام" (New Surplus Mineral Ores License) — investor wizard
 * (/Surplus_Mineral_Issuance/SurplusMineralIssuance?…&LicenseTypeId=11; a saved request reopens with In_Num_RequestId).
 * Probed on TEST 2026-11-26 (drafts 78097–78099). Blocks are `data-block="SurplusMineralsSteps.<step>"`.
 * 4 steps: معلومات الرخصة · موقع الرخصة · المرفقات · الشروط والأحكام. Next shows
 * "يجب تعبئة جميع الحقول الإلزامية بشكل صحيح للإنتقال للتالي" for any missing field; saving step 1 creates the request
 * (ActionCreateOrUpdate_SurplusLicenseRequest_BL).
 *
 *   step 1: applicant info (read-only — company for an investor, personal for an individual) · "العنوان الوطني" (8 fields + one required attachment) · "مدة الرخصة" (select) ·
 *           "المعادن" (multi-select Virtual-Select; each mineral adds a "كمية <mineral>" row — Input_Wells_Amount —
 *           with its own minimum, e.g. رمل ≥ 13 000 t) · 6 "التعهدات" ("تطبيق على الكل", which turns into
 *           "إعادة تعيين" once all are ticked — so only unticked boxes are touched);
 *   step 2: location type radio "ملكية خاصة" / "مشروع" (each reveals its own fields and attachments), then the licence
 *           KML (input accept=".KML") → "انظر على الخريطة" → map SurplusLicense.html, which validates by itself and
 *           enables "تأكيد" — or shows an h2 error such as "تقاطع المواقع" (overlap) or "طلب غير صالح"
 *           ("Error parsing the values of Mineral Codes" when a chosen mineral has no code, e.g. رخام on TEST).
 */
export class SurplusLicensePage extends BasePage {
  readonly wizard: Wizard;
  readonly attempts: SurplusLocationAttempt[] = [];
  /** Quantity entered per mineral on step 1 (after adopting a minimum the screen asked for). */
  readonly quantities: { mineral: string; quantity: string }[] = [];
  /** Exact mineral labels read from the list by availableMinerals(). */
  private offered: string[] = [];

  constructor(page: Page) {
    super(page, 'investor');
    this.wizard = new Wizard(page);
  }

  protected step(name: string): Locator {
    return this.page.locator(`[data-block="SurplusMineralsSteps.${name}"]`);
  }

  /** The block of the step on screen (the extension's step 1 is "SurplusExtenstionStep.LicenseInformationExtenstion"). */
  protected get currentStep(): Locator {
    return this.page
      .locator('[data-block^="SurplusMineralsSteps."], [data-block="SurplusExtenstionStep.LicenseInformationExtenstion"]')
      .filter({ visible: true })
      .first();
  }

  async expectNewLoaded(): Promise<void> {
    await this.page.waitForURL(/\/SurplusMineralIssuance\?/, { timeout: 60_000 });
    await expect(this.wizard.nextButton).toBeVisible({ timeout: 150_000 });
    // The screen keeps loading its data after the fields appear; typing before that ends can be wiped.
    await trackServerActivity(this.page).idle(1_000, 120_000);
  }

  /** Next; throws the app's own rules when it refuses. */
  async next(): Promise<string> {
    let change = await this.wizard.next(180_000);
    // Each mineral's minimum ("رجاء إدخال رقم أكبر من أو يساوي [200000]") is shown only once "التالي" validates the
    // step: adopt the minimums shown and try once more.
    if (!change.moved && (await this.adoptQuantityBounds())) change = await this.wizard.next(180_000);
    if (!change.moved) throw new WizardValidationError(change.from, splitRules(change.errors));
    log.info(`"${change.from}" → "${change.to}"`);
    return change.to;
  }

  /** Uploads `file` into every empty slot of a block (each upload removes one file input). KML inputs are skipped. */
  protected async uploadAllIn(block: Locator, file: string): Promise<number> {
    const inputs = block.locator('input[type=file]:not([accept=".KML"])');
    let uploaded = 0;
    for (let before = await inputs.count(); before > 0; before = await inputs.count()) {
      const activity = trackServerActivity(this.page);
      await inputs.first().setInputFiles(path.resolve(file));
      await expect(inputs).toHaveCount(before - 1, { timeout: 60_000 });
      await activity.idle();
      uploaded++;
    }
    return uploaded;
  }

  /** "التعهدات": "تطبيق على الكل" when boxes are unticked, then any box still empty; each box must end ticked. */
  protected async tickDeclarations(scope: Locator): Promise<number> {
    const boxes = scope.locator('[data-block$="_Declaration"]').getByRole('checkbox');
    if (!(await boxes.count())) return 0;
    const applyAll = scope.getByRole('button', { name: 'تطبيق على الكل', exact: true });
    if ((await scope.locator('[data-block$="_Declaration"]').getByRole('checkbox', { checked: false }).count()) && (await applyAll.isVisible())) {
      await applyAll.scrollIntoViewIfNeeded();
      await applyAll.click();
    }
    const count = await boxes.count();
    for (let i = 0; i < count; i++) {
      const box = boxes.nth(i);
      if (!(await box.isChecked())) await box.check();
      await expect(box, `Declaration ${i + 1} of ${count} is ticked`).toBeChecked();
    }
    return count;
  }

  /**
   * Step 1's read-only applicant section — an accordion below "التحقق من الأهلية" whose title depends on who applies:
   *   company investor     → "معلومات الشركة": الإسم, السجل التجاري, الرقم الموحد, … (TEST 78100);
   *   individual (Nafath)  → "بيانات الفرد": رقم الهوية الوطنية / الإقامة, الاسم الأول, اسم الأب, اسم الجد, اسم العائلة,
   *                          الجنسية (TEST 2026-11-26, individual1).
   * Expands it if collapsed; returns its title and text lines.
   */
  async applicantInfo(): Promise<{ title: string; lines: string[] }> {
    const titles = /^\s*(معلومات الشركة|بيانات الفرد)\s*$/;
    const header = this.step('LicenseInformation').getByRole('button', { name: titles }).first();
    await expect(header, 'Applicant section ("معلومات الشركة" / "بيانات الفرد") on step 1').toBeVisible({ timeout: 60_000 });
    const title = (await header.innerText()).trim();
    if ((await header.getAttribute('aria-expanded')) === 'false') await header.click();
    // `has` takes a locator relative to the accordion item, so the header is matched again by its exact title.
    const item = this.step('LicenseInformation').getByRole('tab').filter({ has: this.page.getByRole('button', { name: title, exact: true }) }).last();
    const panel = item.getByRole('tabpanel').first();
    await expect(panel, `"${title}" opens`).toBeVisible({ timeout: 15_000 });
    await expect(panel).not.toHaveText(/^\s*$/, { timeout: 30_000 });
    const lines = (await panel.innerText()).split('\n').map((l) => l.trim()).filter(Boolean);
    return { title, lines };
  }

  /** Step 1 "معلومات الرخصة": national address (+ its attachment), duration, minerals + quantities, declarations. */
  async fillLicenceInformation(d: SurplusLicenseData['step1'], attachment: string): Promise<void> {
    const s1 = this.step('LicenseInformation');
    for (const [id, value] of Object.entries(d.nationalAddress)) {
      const input = s1.locator(`input[id$="${id}"]`).first();
      if ((await input.inputValue()).trim()) continue;
      await input.fill(value);
      await input.press('Tab');
    }
    const uploaded = await this.uploadAllIn(this.page.locator('[data-block="LicenseInformation.NationalAddress"]'), attachment);
    if (uploaded) log.info(`"العنوان الوطني": ${uploaded} attachment(s) uploaded`);
    const activity = trackServerActivity(this.page);
    await s1.locator('select[id$="LicenseDurationDropdown"]').selectOption({ label: d.duration });
    await activity.idle();
    await this.chooseMinerals(s1, d.minerals);
    await this.tickDeclarations(s1);
  }

  /**
   * "المعادن" multi-select: one mineral per open (each pick reloads the section), then each "كمية <mineral>" row is
   * matched to its mineral by the row's own text (selection order if a row shows no name).
   */
  protected async chooseMinerals(
    s1: Locator,
    minerals: SurplusLicenseData['step1']['minerals'],
    /** The quantity input of a row — the extension's "new minerals" rows use "…Input_Wells_Amount2". */
    quantityInput = 'input[id*="Input_Wells_Amount"]',
  ): Promise<void> {
    if (!minerals.length) throw new Error('step1.minerals is empty — choose at least one mineral.');
    const combo = this.page.locator('[data-block="LicenseInformation.MineralsClassC_DDL"] [role=combobox]').filter({ visible: true }).first();
    const list = new MultiSelect(combo);
    const already = await list.selected();
    const labels: string[] = [];
    for (const { name } of minerals) {
      await combo.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      // A label read from the list itself (availableMinerals) is exact already — no lookup by search needed.
      const label = this.offered.includes(name) ? name : await this.mineralLabel(list, name);
      labels.push(label);
      if (already.includes(label)) continue;
      const activity = trackServerActivity(this.page);
      await list.select([label]);
      await activity.idle();
    }

    const rows = s1.locator(quantityInput).filter({ visible: true });
    const rowLabels = () =>
      rows.evaluateAll(
        (inputs, sel) =>
          inputs.map((input) => {
            let row: HTMLElement | null = input.parentElement;
            while (row?.parentElement && row.parentElement.querySelectorAll(sel).length === 1) row = row.parentElement;
            return (row?.textContent ?? '').replace(/\s+/g, ' ');
          }),
        quantityInput,
      );
    const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
    // With many minerals a pick can be lost while the section reloads after the previous one: pick again any
    // mineral that has no "كمية <mineral>" row yet (select() leaves already-selected options alone).
    for (let round = 1; round <= 3; round++) {
      await expect.poll(() => rows.count(), { timeout: 15_000 }).toBeGreaterThanOrEqual(Math.min(labels.length, 1)).catch(() => undefined);
      const texts = await rowLabels();
      const missing = labels.filter((l) => !texts.some((t) => t.includes(`كمية ${squash(l)}`)));
      if (!missing.length || texts.length >= labels.length) break;
      log.warn(`Round ${round}: no quantity row for ${missing.join(' | ')} — selecting again`);
      for (const label of missing) {
        await combo.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        const activity = trackServerActivity(this.page);
        await list.select([label]);
        await activity.idle();
      }
    }
    await expect(rows, `One quantity row per mineral (${minerals.length})`).toHaveCount(minerals.length, { timeout: 30_000 });
    const rowTexts = await rows.evaluateAll(
      (inputs, sel) =>
        inputs.map((input) => {
          // Smallest ancestor that holds only this quantity input = the mineral's row.
          let row: HTMLElement | null = input.parentElement;
          while (row?.parentElement && row.parentElement.querySelectorAll(sel).length === 1) row = row.parentElement;
          return row?.innerText ?? '';
        }),
      quantityInput,
    );
    const used = new Set<number>();
    for (const [i, { quantity }] of minerals.entries()) {
      const name = labels[i];
      let index = rowTexts.findIndex((text, r) => !used.has(r) && text.includes(`كمية ${name}`));
      if (index < 0) index = i;
      used.add(index);
      const input = rows.nth(index);
      await input.fill(quantity);
      await input.press('Tab');
      // Each mineral has its own minimum / maximum ("رجاء إدخال رقم أكبر من أو يساوي [13000]"): adopt the bound shown.
      const bound = await this.quantityBound(input);
      if (bound) {
        log.warn(`Mineral "${name}": ${quantity} t refused (${bound.message}) — using ${bound.value} t`);
        await input.fill(bound.value);
        await input.press('Tab');
        await expect.poll(() => this.quantityBound(input).then((b) => b?.message ?? ''), { message: `Quantity of "${name}" still refused`, timeout: 10_000 }).toBe('');
      }
      this.quantities.push({ mineral: name, quantity: bound?.value ?? quantity });
      log.info(`Mineral "${name}": ${bound?.value ?? quantity} t`);
    }
  }

  /**
   * Refills every quantity row showing a min/max message with that bound. Returns how many changed.
   * Works from the messages back to their input: a row in error is not reliably "visible" to Playwright, and the
   * messages can carry direction marks (U+200E/F), so the text is matched loosely.
   */
  protected async adoptQuantityBounds(): Promise<number> {
    await this.page.waitForTimeout(1_000);
    const found = await this.currentStep.evaluate((root) => {
      const out: { id: string; mineral: string; value: string; message: string }[] = [];
      const seen = new Set<Element>();
      for (const el of Array.from(root.querySelectorAll<HTMLElement>('span, div'))) {
        if (el.children.length || !/يساوي/.test(el.textContent ?? '')) continue;
        const m = (el.textContent ?? '').match(/(أكبر|أقل)[^\d[]*يساوي\D*?(\d[\d,]*)/);
        if (!m) continue;
        let row: HTMLElement | null = el.parentElement;
        while (row && !row.querySelector('input')) row = row.parentElement;
        const input = row?.querySelector<HTMLInputElement>('input');
        if (!input?.id || seen.has(input)) continue;
        seen.add(input);
        let wide: HTMLElement = row!;
        while (wide.parentElement && wide.parentElement.querySelectorAll('input').length === 1) wide = wide.parentElement;
        const mineral = ((wide.textContent ?? '').match(/كمية\s+(.+?)(?=أدخل|رجاء|طن|$)/)?.[1] ?? input.id).replace(/\s+/g, ' ').trim();
        out.push({ id: input.id, mineral, value: m[2].replace(/,/g, ''), message: m[0].trim() });
      }
      return out;
    });
    log.info(`After "التالي": ${found.length} quantity row(s) ask for another value`);
    for (const f of found) {
      const input = this.page.locator(`[id="${f.id}"]`);
      log.warn(`Mineral "${f.mineral}": ${await input.inputValue()} t refused (${f.message}) — using ${f.value} t`);
      await input.scrollIntoViewIfNeeded();
      // A row in error shows "…Input_Wells_Amount2", which the app swaps back for "…Input_Wells_Amount" as soon as the
      // value changes — so blur with the keyboard, not through the (replaced) element.
      await input.fill(f.value);
      await this.page.keyboard.press('Tab');
      await trackServerActivity(this.page).idle();
      const entry = this.quantities.find((q) => q.mineral.replace(/\s+/g, ' ') === f.mineral);
      if (entry) entry.quantity = f.value;
    }
    return found.length;
  }

  /** Quantity bound the screen asks for under `input` (its validation message), or undefined when the value is accepted. */
  private async quantityBound(input: Locator): Promise<{ value: string; message: string } | undefined> {
    await this.page.waitForTimeout(300);
    const text = await input.evaluate((el) => {
      let row: HTMLElement | null = el.parentElement;
      while (row?.parentElement && row.parentElement.querySelectorAll('input[id*="Input_Wells_Amount"]').length === 1) row = row.parentElement;
      return row?.textContent ?? '';
    });
    const m = text.match(/(أكبر|أقل)[^\d\[]*يساوي\D*?(\d[\d,]*)/);
    return m ? { value: m[2].replace(/,/g, ''), message: m[0] } : undefined;
  }

  /** Every mineral the "المعادن" list offers (the list is virtualized, so this reads past the rendered options). */
  async availableMinerals(): Promise<string[]> {
    const combo = this.page.locator('[data-block="LicenseInformation.MineralsClassC_DDL"] [role=combobox]').first();
    await combo.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    this.offered = await new MultiSelect(combo).allOptions();
    return this.offered;
  }

  /** Exact option label for `name`: the label itself, or the ONLY option containing it. */
  private async mineralLabel(list: MultiSelect, name: string): Promise<string> {
    const found = await list.find(name);
    if (found.includes(name)) return name;
    if (found.length === 1) return found[0];
    throw new Error(found.length ? `Mineral "${name}" matches several options: ${found.join(' | ')} — use the exact label.` : `Mineral "${name}" is not offered.`);
  }

  /** Step 2 "موقع الرخصة": location type with its details and attachments, then the licence location. */
  async fillLocation(type: SurplusLocationType, d: SurplusLicenseData['location'], attachment: string): Promise<void> {
    const s2 = this.step('LicenseLocation');
    const label = SURPLUS_LOCATION_TYPES[type];
    const radio = s2.getByRole('radio', { name: label, exact: true });
    if (!(await radio.isChecked())) {
      const activity = trackServerActivity(this.page);
      await s2.getByText(label, { exact: true }).first().click();
      await activity.idle();
      await expect(radio, `Location type "${label}"`).toBeChecked();
    }
    log.info(`Location type "${label}"`);
    if (type === 'project') {
      await this.fillIfEmpty(s2.locator('input[id$="OwnerName"]').filter({ visible: true }).first(), d.project.name);
      await this.fillIfEmpty(s2.locator('input[id$="ProjectOwner"]').filter({ visible: true }).first(), d.project.owner);
      await this.fillIfEmpty(s2.locator('textarea[id$="TextArea_ProjectOverview"]').filter({ visible: true }).first(), d.project.overview);
    } else {
      await this.fillIfEmpty(s2.locator('input[id$="OwnerName"]').filter({ visible: true }).first(), d.private.ownerName);
      await this.fillIfEmpty(s2.locator('input[id$="DeedNumber"]').filter({ visible: true }).first(), d.private.deedNumber);
      await pickDate(s2.locator('input[id$="Input_DeedDate"]'), d.private.deedDate);
      await s2.locator('select[id$="DeedTypes"]').selectOption({ label: d.private.deedType });
    }
    const uploaded = await this.uploadAllIn(s2, attachment);
    if (uploaded) log.info(`"${label}": ${uploaded} attachment(s) uploaded`);
    await this.placeLicence(d);
  }

  private async fillIfEmpty(field: Locator, value: string): Promise<void> {
    if ((await field.inputValue()).trim()) return;
    await field.fill(value);
    await field.press('Tab');
  }

  /** Licence KML (random square in Saudi Arabia) → map → "تأكيد"; new locations while the map refuses. */
  private async placeLicence(d: SurplusLicenseData['location']): Promise<void> {
    const dir = path.resolve('test-data', 'kml', 'generated');
    fs.mkdirSync(dir, { recursive: true });
    for (let round = 1; round <= d.maxAttempts; round++) {
      // Numbered across calls, so a resubmit's locations follow the earlier ones in `attempts`.
      const attempt = this.attempts.length + 1;
      const kml = generateKml({ region: 'saudi', widthKm: d.licenceSideKm, heightKm: d.licenceSideKm, name: `Automation surplus ${Date.now()}` });
      const file = path.join(dir, `surplus-licence-${attempt}.kml`);
      fs.writeFileSync(file, kml.kml);
      const centre = `${kml.center.lat}, ${kml.center.lon}`;
      log.info(`Location attempt ${attempt}: centre ${centre}`);

      await this.uploadKml(file);
      const map = await this.openMap(d.mapTimeoutMs);
      const result = await this.confirmMap(map, d.mapTimeoutMs);
      this.attempts.push({ attempt, centre, result });
      if (!MAP_REFUSAL.test(result)) {
        log.info(`Licence location confirmed on attempt ${attempt} — ${result}`);
        return;
      }
      log.warn(`Map refused attempt ${attempt}: ${result}`);
      if (/Mineral Codes/.test(result)) throw new NoLocationAcceptedError(`The map cannot read the minerals' codes (${result}) — a chosen mineral has no mineral code; choose another.`);
      const close = map.getByRole('button', { name: 'إغلاق' });
      if (await close.isVisible().catch(() => false)) await close.dispatchEvent('click');
    }
    throw new NoLocationAcceptedError(`No location accepted in ${d.maxAttempts} attempts: ${this.attempts.map((a) => a.result).join(' | ')}`);
  }

  private async uploadKml(file: string): Promise<void> {
    const activity = trackServerActivity(this.page);
    const parsed = this.page.waitForResponse((r) => r.url().includes('ActionBinaryDataToText'), { timeout: 60_000 });
    await this.step('LicenseLocation').locator('input[type=file][accept=".KML"]').setInputFiles(file);
    await parsed;
    // The coordinate rows render after the parse; opening the map before that loads it without them.
    await activity.idle();
    await this.page.waitForTimeout(2_000);
  }

  private async openMap(timeout: number): Promise<Frame> {
    const before = new Set(this.page.frames().map((f) => f.url()));
    const button = this.step('LicenseLocation').getByRole('button', { name: 'انظر على الخريطة' });
    await button.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await button.click();
    await expect
      .poll(() => this.page.frames().some((f) => /MapComponent\/SurplusLicense\.html/.test(f.url()) && !before.has(f.url())), { timeout, message: 'The licence map did not load' })
      .toBe(true);
    // The map iframe can reload once after opening; always work on the newest one.
    await this.page.waitForTimeout(3_000);
    return this.page.frames().filter((f) => /MapComponent\/SurplusLicense\.html/.test(f.url())).pop()!;
  }

  /** Waits for the map's verdict; clicks "تأكيد" once it stays enabled with no error. Returns the message. */
  private async confirmMap(map: Frame, timeout: number): Promise<string> {
    const confirm = map.locator('#btnSubmit');
    await expect(confirm).toBeAttached({ timeout });
    let verdict = '';
    let enabledSince = 0;
    await expect
      .poll(
        async () => {
          const errors = await map.getByRole('heading', { level: 2 }).allInnerTexts().catch(() => [] as string[]);
          if (errors.length) {
            const detail = await map.locator('body').innerText().catch(() => '');
            return (verdict = [errors.join(' | '), detail.match(/Error:[^\n]*/)?.[0] ?? ''].filter(Boolean).join(' — '));
          }
          if (!(await confirm.isEnabled().catch(() => false))) enabledSince = 0;
          else if (!enabledSince) enabledSince = Date.now();
          else if (Date.now() - enabledSince > 4_000) return (verdict = 'ok');
          return '';
        },
        { timeout, intervals: [1_000], message: 'The licence map neither enabled "تأكيد" nor reported an error' },
      )
      .not.toBe('');
    if (verdict !== 'ok') return verdict;
    const toastsBefore = await this.feedback.count();
    await confirm.dispatchEvent('click');
    let message = '';
    await expect
      .poll(async () => (message = [...(await this.feedback.textsSince(toastsBefore)), ...(await map.getByRole('heading').allInnerTexts().catch(() => [] as string[]))].join(' | ')), {
        timeout,
        intervals: [1_000],
        message: 'The licence map showed no result after "تأكيد"',
      })
      .not.toBe('');
    return message;
  }

  /** Step 3 "المرفقات": every empty attachment slot gets `attachment`. */
  async fillAttachments(attachment: string): Promise<number> {
    const uploaded = await this.uploadAllIn(this.currentStep, attachment);
    log.info(`"المرفقات": ${uploaded} attachment(s) uploaded`);
    return uploaded;
  }

  /** Step 4 "الشروط والأحكام": accept the terms, "إرسال", read the request number from the success dialog. */
  async acceptTermsAndSubmit(): Promise<string> {
    // Every checkbox of this step is mandatory — "إرسال" stays disabled until all are ticked.
    const terms = this.currentStep.getByRole('checkbox');
    const count = await terms.count();
    expect(count, '"الشروط والأحكام" has checkboxes to accept').toBeGreaterThan(0);
    for (let i = 0; i < count; i++) {
      const box = terms.nth(i);
      if (!(await box.isChecked())) {
        await box.scrollIntoViewIfNeeded();
        await box.check();
      }
      await expect(box, `Terms checkbox ${i + 1} of ${count} is ticked`).toBeChecked();
    }
    log.info(`"الشروط والأحكام": ${count} checkbox(es) ticked`);
    const submit = this.page.getByRole('button', { name: /^\s*(إرسال|تقديم)\s*$/ }).filter({ visible: true }).first();
    await expect(submit).toBeEnabled({ timeout: 15_000 });
    const errorsBefore = await this.feedback.count();
    await submit.click();
    const success = this.page.getByRole('dialog').filter({ hasText: /رقم الطلب\s*#?\s*\d+/ });
    let errors: string[] = [];
    await expect
      .poll(async () => (await success.isVisible()) || (errors = await this.feedback.textsSince(errorsBefore)).length > 0, {
        timeout: 120_000,
        message: '"إرسال" showed neither the success dialog nor an error',
      })
      .toBe(true);
    if (!(await success.isVisible())) {
      const rules = splitRules(errors);
      if (rules.some((r) => SUBMIT_LOCATION_ERROR.test(r))) throw new LocationRefusedAtSubmitError('إرسال (Submit)', rules);
      throw new WizardValidationError('إرسال (Submit)', rules);
    }
    const text = await success.innerText();
    const number = text.match(/رقم الطلب\s*#?\s*(\d+)/)?.[1] ?? '';
    log.info(`Submitted — request ${number}: ${text.split('\n')[0]}`);
    const home = success.getByText('العودة إلى الصفحة الرئيسية');
    if (await home.isVisible()) {
      await home.click();
      await expect(success).toBeHidden({ timeout: 60_000 });
    }
    return number;
  }

  /**
   * acceptTermsAndSubmit; when "إرسال" refuses the location, back to "موقع الرخصة", a new licence location, forward
   * again and resubmit — up to d.submitRetries times.
   */
  async submitRetryingLocation(d: SurplusLicenseData['location']): Promise<string> {
    for (let retry = 0; ; retry++) {
      try {
        return await this.acceptTermsAndSubmit();
      } catch (e) {
        if (!(e instanceof LocationRefusedAtSubmitError) || retry >= d.submitRetries) throw e;
        log.warn(`"إرسال" refused the location (${e.rules.join(' | ')}) — new location, retry ${retry + 1}/${d.submitRetries}`);
        await this.feedback.closeAll();
        await this.backTo('موقع الرخصة');
        await this.placeLicence(d);
        while ((await this.next()) !== 'الشروط والأحكام');
      }
    }
  }

  /** "السابق" until the named step is active. */
  async backTo(name: string): Promise<void> {
    const target = (await this.wizard.stepNames()).indexOf(name);
    if (target < 0) throw new Error(`The wizard has no step "${name}"`);
    for (let from = await this.wizard.activeIndex(); from > target; from = await this.wizard.activeIndex()) {
      const activity = trackServerActivity(this.page);
      await this.wizard.previousButton.click();
      await expect
        .poll(async () => { const now = await this.wizard.activeIndex(); return now >= 0 && now < from; }, { timeout: 180_000, message: `"السابق" did not leave step ${from + 1}` })
        .toBe(true);
      await activity.idle();
    }
    log.info(`Back at "${name}"`);
  }
}
