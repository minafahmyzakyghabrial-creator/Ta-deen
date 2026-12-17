import { expect, Locator } from '@playwright/test';
import { MultiSelect } from '@components/MultiSelect';
import { pickDate } from '@utils/field-helper';
import { createLogger } from '@utils/logger';
import { trackServerActivity } from '@utils/os-waits';
import { splitRules, WizardValidationError } from '@utils/validation';
import { PublicProjectLicensePage } from './PublicProjectLicensePage';

const log = createLogger('PublicProjects');

/** Shown on Next of step 1 when the chosen licence already has an open request (VERIFIED on TEST 2026-11-05/08). */
const PENDING_REQUESTS = /طلبات معلقة/;
/** Step 2 — read-only locations + "التعهدات"; nothing to upload. */
const LOCATION_STEP = /موقع الرخصة/;

export class LicencesHavePendingRequestsError extends Error {
  constructor(readonly licences: string[]) {
    super(
      `Every licence offered for extension already has a pending request: ${licences.join(', ')}. ` +
        'Wait until those requests finish (or are cancelled), or use another investor.',
    );
    this.name = 'LicencesHavePendingRequestsError';
  }
}

/** Step 3 "خطة العمل والإنفاق" values the extension changes (everything else stays as carried over from the licence). */
export interface ExtensionWorkPlan {
  /** "أقصى عمق للمحجر (م)" — maximum quarry depth in metres; omitted = keep the licence's value. */
  readonly quarryDepthM?: string;
}

export interface ExtensionStep1 {
  /** Licence to extend; '' = the first offered licence without a pending request. */
  readonly licence: string;
  /** New contract end / licence expiry = the licence's earliest allowed date + this many months. */
  readonly extendByMonths: number;
}

/**
 * "تمديد رخصة مواد بناء للمشاريع العامة خارج نطاق المشروع" — investor wizard
 * (/Licenses_PublicProjects/New_PublicProjects_Request?…&LicenseTypeId=42), same 6 steps as the issuance.
 * VERIFIED on TEST (2026-11-05 and 2026-11-08):
 *   - step 1 "اختر الرخصة" (single Virtual-Select) lists the company's licences; choosing one PRE-FILLS the project
 *     information, the contract start (locked) and the class-ج minerals/quantities from that licence;
 *   - "تاريخ انتهاء العقد" and "تاريخ انتهاء الرخصة" must be after the licence's current end: their pickers' minimum
 *     date is that day + 1 (e.g. 2027-04-18 for licence 20261000079), so the dates are derived from it;
 *   - Next refuses a licence with an open request: "لا يمكنك تمديد الرخصة ما دامت هناك طلبات معلقة خاصة بها".
 *
 * Steps 2–5 are passed generically (declarations + empty attachment slots + Next — see passRemainingSteps) and report
 * the app's own rules if a step needs more data.
 */
export class PublicProjectExtensionPage extends PublicProjectLicensePage {
  private get step1(): Locator {
    return this.step('Step1_LicenseInformation');
  }

  private get licencePicker(): Locator {
    return this.step1.getByRole('combobox', { name: 'Select an option' }).first();
  }

  private get licenceOptions(): Locator {
    return this.page.locator('.vscomp-option').filter({ visible: true });
  }

  override async expectNewLoaded(): Promise<void> {
    await this.page.waitForURL(/\/New_PublicProjects_Request\?/, { timeout: 60_000 });
    await expect(this.licencePicker).toBeVisible({ timeout: 90_000 });
    await trackServerActivity(this.page).idle();
  }

  /** Licence numbers offered in "اختر الرخصة" — only the ~10 the virtualized list renders (search for others). */
  async licences(): Promise<string[]> {
    await this.licencePicker.click();
    await expect(this.licenceOptions.first()).toBeVisible({ timeout: 30_000 });
    const offered = (await this.licenceOptions.allInnerTexts()).map((t) => t.trim()).filter(Boolean);
    await this.page.keyboard.press('Escape');
    await this.page.locator('body').click({ position: { x: 5, y: 300 } });
    return offered;
  }

  /**
   * Chooses a licence; its project information and minerals load from it. Picked through the list's search box:
   * the list is virtualized and renders only ~10 options, so a licence further down (e.g. 20261000097 on
   * 2026-11-22) is not in the DOM until searched for.
   */
  private async chooseLicence(licence: string): Promise<void> {
    const activity = trackServerActivity(this.page);
    await new MultiSelect(this.licencePicker).select([licence]);
    await expect(this.licencePicker).toContainText(licence);
    await activity.idle();
    await expect(this.step1.getByRole('textbox', { name: '*اسم المشروع' })).not.toHaveValue('', { timeout: 30_000 });
  }

  /** Earliest allowed new end date (day after the licence's current end), read from the contract-end picker. */
  private async earliestEndDate(): Promise<Date> {
    const min = await this.step1
      .locator('input[id$="Input_ContractExpiryDate"]')
      .evaluate((el) => {
        const value = (el as HTMLInputElement & { _flatpickr?: { config: { minDate?: Date } } })._flatpickr?.config.minDate;
        return value ? new Date(value).toISOString() : '';
      });
    return min ? new Date(min) : new Date(Date.now() + 86_400_000);
  }

  private async fillDates(extendByMonths: number): Promise<string> {
    const min = await this.earliestEndDate();
    const end = new Date(min.getFullYear(), min.getMonth() + extendByMonths, Math.min(min.getDate(), 28));
    const iso = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, '0')}-${String(end.getDate()).padStart(2, '0')}`;
    await pickDate(this.step1.locator('input[id$="Input_ContractExpiryDate"]'), iso);
    const expiry = this.step1.locator('input[id$="Input_LicenseExpiryDate2"]');
    await expect(expiry).toBeEnabled({ timeout: 30_000 });
    await pickDate(expiry, iso);
    return iso;
  }

  /**
   * Step 1: tries `d.licence`, or every offered licence in turn, until Next is accepted. Returns the licence used.
   * Throws LicencesHavePendingRequestsError when every candidate has an open request.
   */
  async completeLicenceInformation(d: ExtensionStep1, reopen: () => Promise<void>): Promise<{ licence: string; newEnd: string }> {
    // A given licence is searched for on a fresh form (chooseLicence): reading the list first leaves the picker
    // "expanded" with hidden options, and the list renders only ~10 licences anyway (TEST 2026-11-22).
    let candidates = d.licence ? [d.licence] : [];
    if (!candidates.length) {
      candidates = await this.licences();
      if (!candidates.length) throw new Error('"اختر الرخصة" offers no licence to extend for this investor.');
    }
    const blocked: string[] = [];
    for (const licence of candidates) {
      // A fresh form each time: after the list was read (or a licence refused) the picker does not reopen reliably.
      await reopen();
      await this.chooseLicence(licence);
      const newEnd = await this.fillDates(d.extendByMonths);
      await this.tickDeclarations(this.step1);
      const change = await this.wizard.next(180_000);
      if (change.moved) {
        log.info(`Licence ${licence} → new end ${newEnd}; "${change.from}" → "${change.to}"`);
        return { licence, newEnd };
      }
      const rules = splitRules(change.errors);
      if (!rules.some((r) => PENDING_REQUESTS.test(r))) throw new WizardValidationError(change.from, rules);
      log.warn(`Licence ${licence} has a pending request — ${rules.join(' | ')}`);
      blocked.push(licence);
    }
    throw new LicencesHavePendingRequestsError(blocked);
  }

  /**
   * Steps 2…5: every empty attachment slot (`attachment`, not on step 2) + declarations + Next, until the terms step ("إرسال"
   * visible). Fails with the app's rules when a step needs more.
   * VERIFIED on TEST (2026-11-22, licence 20261000097): step 2's locations are read-only (from the licence) and only
   * its "التعهدات" are required; step 3's fields are all pre-filled but its 2 attachment slots are empty and required
   * ("يجب تعبئة جميع الحقول الإلزامية …").
   * Step 3 "خطة العمل والإنفاق" also gets `workPlan.quarryDepthM` in "أقصى عمق للمحجر (م)" (Input_MaximumQuarryDepthM,
   * pre-filled from the licence — 1 for 20261000097) when given.
   */
  async passRemainingSteps(attachment: string, workPlan: ExtensionWorkPlan = {}): Promise<string[]> {
    const passed: string[] = [];
    while (!(await this.page.getByRole('button', { name: 'إرسال', exact: true }).isVisible())) {
      const step = await this.wizard.activeName();
      // Scoped to the visible step block — `main` did not contain step 2's "التعهدات".
      const block = this.page.locator('[data-block^="PublicProjects_Steps.Step"]').filter({ visible: true }).first();
      if (workPlan.quarryDepthM && /خطة العمل/.test(step)) await this.fillQuarryDepth(block, workPlan.quarryDepthM);
      // Step 2 "موقع الرخصة" is read-only (the licence's locations) — its file input belongs to the location map and
      // never empties, so uploading there waited 60 s and failed (TEST 2026-11-22). Only its declarations are needed.
      if (!LOCATION_STEP.test(step)) {
        const uploaded = await this.uploadAllIn(block, attachment);
        if (uploaded) log.info(`"${step}": ${uploaded} attachment(s) uploaded`);
      }
      const ticked = await this.acceptDeclarations(block);
      if (ticked) log.info(`"${step}": ${ticked} declaration(s) accepted`);
      await this.next();
      passed.push(step);
    }
    return passed;
  }

  /**
   * "التعهدات" of a step: scrolls down to the section, clicks "تطبيق على الكل", expands the section when it is
   * collapsed (it can load collapsed — TEST 2026-11-22, step 2), ticks any box still empty and checks that every box
   * is ticked. Returns the number of declarations (0 = the step has none).
   */
  private async acceptDeclarations(step: Locator): Promise<number> {
    const applyAll = step.getByRole('button', { name: 'تطبيق على الكل', exact: true }).last();
    if (!(await applyAll.count())) return 0;
    const section = step.locator('[role=tab]').filter({ has: this.page.getByRole('button', { name: 'تطبيق على الكل', exact: true }) }).last();
    await applyAll.scrollIntoViewIfNeeded();
    const activity = trackServerActivity(this.page);
    await applyAll.click();
    await activity.idle();
    const boxes = section.getByRole('checkbox');
    if (!(await boxes.first().isVisible().catch(() => false))) {
      // Collapsed: the header text toggles the section.
      await section.getByText('التعهدات', { exact: true }).first().click();
      await expect(boxes.first(), '"التعهدات" opens').toBeVisible({ timeout: 10_000 });
    }
    const count = await boxes.count();
    for (let i = 0; i < count; i++) {
      const box = boxes.nth(i);
      if (!(await box.isChecked())) {
        await box.scrollIntoViewIfNeeded();
        await box.check();
      }
      await expect(box, `Declaration ${i + 1} of ${count} is ticked`).toBeChecked();
    }
    return count;
  }

  /** Step 3 "أقصى عمق للمحجر (م)" — replaces the value carried over from the licence. */
  private async fillQuarryDepth(step3: Locator, metres: string): Promise<void> {
    const depth = step3.locator('input[id$="Input_MaximumQuarryDepthM"]').filter({ visible: true }).first();
    await expect(depth, '"أقصى عمق للمحجر (م)" on step 3').toBeVisible({ timeout: 30_000 });
    const before = await depth.inputValue();
    await depth.fill(metres);
    await depth.press('Tab');
    await expect(depth).toHaveValue(metres);
    log.info(`"أقصى عمق للمحجر (م)": ${before || '(empty)'} → ${metres}`);
  }
}
