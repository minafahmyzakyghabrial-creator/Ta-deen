import { expect, Locator } from '@playwright/test';
import { SmallMiningLicenseData } from '@data/small-mining-license.data';
import { BmqLicenseData } from '@data/bmq-license.data';
import { pickDate } from '@utils/field-helper';
import { areaKm2, NoLocationAcceptedError, SmallMiningLicensePage } from '@pages/investor/small-mining/SmallMiningLicensePage';
import { createLogger } from '@utils/logger';
import { trackServerActivity } from '@utils/os-waits';

const log = createLogger('BMQ');

/** BMQ wizard step label → block name (only 'Attachments' is special-cased by the shared step filler). */
export const BMQ_STEPS: Readonly<Record<string, string>> = {
  'معلومات الرخصة': 'LicenseInformation',
  'موقع الرخصة': 'LicenseLocation',
  'خطة العمل والإنفاق': 'WorkPlan',
  'إثبات القدرة المالية': 'ProofofFinancialCapability',
  'خطة الأثر الاجتماعي': 'SocialImpactPlan',
  'خطة الأثر البيئي': 'EnvironmentalImpactPlan',
  'المرفقات': 'Attachments',
  'الشروط والأحكام': 'TermsandConditions',
};

/** The step whose "إرسال" submits a BMQ request (there is no "الدفع" step). */
export const BMQ_LAST_STEP = 'الشروط والأحكام';

/**
 * "إصدار رخصة محجر مواد بناء" (BMQ) — investor wizard /Licenses_BMQ/New_BMQ_Request?In_LicenseType=12 (TEST 2026-12-07).
 * 8 steps: معلومات الرخصة · موقع الرخصة · خطة العمل والإنفاق · إثبات القدرة المالية · خطة الأثر الاجتماعي ·
 * خطة الأثر البيئي · المرفقات · الشروط والأحكام. Built like the Licenses_MSM wizard, so the small mine page object is
 * reused; what differs (VERIFIED on TEST 2026-12-07, draft 78566 on exploration licence 20260311535):
 *   - step containers are `data-block="BMQ_Steps.Step1_LicenseInformation"`, `BMQ_Steps2.Step2_LicsenseLocation`, …;
 *   - step 1 has no declarations; "نوع محجر مواد البناء" radio "خارج المجمعات التعدينية" first, then the "رخصة الكشف"
 *     list (b…-Dropdown_LicenseId), then "مدة الرخصة" 1–10 (locked until a licence is chosen) and "المعادن"
 *     (Interaction.DropdownTags — licence 535 offers only "البحص:(أي صخر ملائم للاستغلال كبحص)");
 *   - Next on step 1 saves via ActionCreateOrUpdate_BMQLicenseRequest_BL;
 *   - step 2 opens on "حدد جزءًا من الموقع" with the licence corners, plus "الالتزامات والتعهدات المتعلقة بالموقع"
 *     (2 checkboxes, "تطبيق على الكل").
 * Steps 3–8 are not seen yet: filled by the generic step filler.
 */
export class BmqLicensePage extends SmallMiningLicensePage {
  protected override readonly urlPattern = /\/New_BMQ_Request\?/;
  protected override readonly steps = BMQ_STEPS;
  protected override readonly stepsRootSelector = '[data-block^="BMQ_Steps"]';
  protected override readonly saveAction = 'ActionCreateOrUpdate_BMQLicenseRequest_BL';
  protected override readonly mineralsSelector = '[data-block="Interaction.DropdownTags"] [role=combobox]';
  protected override readonly hasStep1Declarations = false;
  protected override readonly submitBlock = 'TermsandConditions';
  protected override readonly billRequiredOnSubmit = false;

  /**
   * Generic step filler, then what it leaves out on BMQ (step 3, TEST 2026-12-07): the "تاريخ تأسيس المنشأة" calendar,
   * the Virtual-Select multi-selects still on "اختر", and fields set by label (data.labelValues — the generic filler
   * puts 10 everywhere and keeps a pre-filled 0).
   */
  override async fillCurrentStep(d: SmallMiningLicenseData): Promise<string[]> {
    const filled = await super.fillCurrentStep(d);
    const b = d as BmqLicenseData;
    const step = this.stepBlock('');

    const established = step.locator('input[id$="EstablishmentDate"]');
    if ((await established.count()) && b.establishmentDate && !(await established.first().inputValue())) {
      await pickDate(established.first(), b.establishmentDate);
      filled.push(`تاريخ تأسيس المنشأة=${b.establishmentDate}`);
    }

    filled.push(...(await this.fillEmptyMultiSelects(step)));

    // "الآثار الناجمة عن أنشطة التعدين" (step 6): the table lists every impact type with EMPTY cells, so the generic
    // filler thinks it has rows. Its "إضافة" opens one popup covering all types (multi-selects + "الرصد"), as in
    // public projects. Opened while any data cell is still empty.
    const impacts = step.locator('table').filter({ hasText: 'إجراءات التخفيف من الآثار' }).filter({ visible: true });
    for (let i = 0, n = await impacts.count(); i < n; i++) {
      const table = impacts.nth(i);
      const empty = await table.evaluate((t) =>
        Array.from(t.querySelectorAll('tbody tr')).some((tr) => Array.from(tr.querySelectorAll('td')).slice(1, -1).some((td) => !(td.textContent ?? '').trim())),
      );
      if (!empty) continue;
      const opener = table.locator('xpath=following::button[contains(normalize-space(.), "إضافة")][1]');
      filled.push(`impacts popup: ${await this.addRow(opener, d)}`);
    }

    for (const [label, value] of Object.entries(b.labelValues ?? {})) {
      const id = await this.inputIdByLabel(step, label);
      if (!id) continue;
      const input = this.page.locator(`[id="${id}"]`);
      if (!(await input.isEditable().catch(() => false)) || (await input.inputValue()) === value) continue;
      await input.fill(value);
      await input.press('Tab');
      filled.push(`${label}=${value}`);
    }

    for (const [header, value] of Object.entries(b.columnValues ?? {})) {
      for (const id of await this.inputIdsInColumn(step, header)) {
        const input = this.page.locator(`[id="${id}"]`);
        if (!(await input.isEditable().catch(() => false)) || (await input.inputValue()) === value) continue;
        await input.fill(value);
        await input.press('Tab');
        filled.push(`${header}=${value}`);
      }
    }
    await trackServerActivity(this.page).idle(1_000);
    log.info(`"${await this.activeStep()}": BMQ extras done`);
    return filled;
  }

  /** Id of the single input/textarea under the field whose label text (without "*") is `label`; '' when none. */
  private inputIdByLabel(step: Locator, label: string): Promise<string> {
    return step.evaluate((root, wanted) => {
      const norm = (s: string) => s.replace(/\*/g, '').replace(/\s+/g, ' ').trim();
      const target = norm(wanted);
      const labels = Array.from(root.querySelectorAll('*')).filter(
        (e) => norm(e.textContent ?? '') === target && !Array.from(e.children).some((c) => norm(c.textContent ?? '') === target),
      );
      for (const l of labels) {
        for (let n = l.parentElement, k = 0; n && k < 4; n = n.parentElement, k++) {
          const inputs = n.querySelectorAll('input:not([type=hidden]):not([type=radio]):not([type=checkbox]), textarea');
          if (inputs.length === 1) return (inputs[0] as HTMLElement).id;
          if (inputs.length > 1) break;
        }
      }
      return '';
    }, label);
  }

  /** Ids of the inputs in the column headed `header` (without "*") of every visible table in the step. */
  private inputIdsInColumn(step: Locator, header: string): Promise<string[]> {
    return step.evaluate((root, wanted) => {
      const norm = (s: string) => s.replace(/\*/g, '').replace(/\s+/g, ' ').trim();
      const ids: string[] = [];
      for (const table of Array.from(root.querySelectorAll('table'))) {
        if (!table.getClientRects().length) continue;
        const heads = Array.from(table.querySelectorAll('thead th'));
        const col = heads.findIndex((th) => norm(th.textContent ?? '') === norm(wanted));
        if (col < 0) continue;
        for (const tr of Array.from(table.querySelectorAll('tbody tr'))) {
          const cell = tr.querySelectorAll('td')[col];
          const input = cell?.querySelector('input:not([type=hidden]):not([type=file]), textarea') as HTMLElement | null;
          if (input?.id && input.getClientRects().length) ids.push(input.id);
        }
      }
      // Div "tables" (BMQ "إثبات القدرة المالية", TEST 2026-12-07): a header row of labels ("*الرصيد المتاح" |
      // "*المرفق"), then rows whose children line up with it.
      const inputSel = 'input:not([type=hidden]):not([type=file]):not([type=checkbox]):not([type=radio]), textarea';
      const labels = Array.from(root.querySelectorAll('*')).filter(
        (e) => norm(e.textContent ?? '') === norm(wanted) && !Array.from(e.children).some((c) => norm(c.textContent ?? '') === norm(wanted)),
      );
      for (const label of labels) {
        if (label.closest('table') || !label.getClientRects().length) continue;
        // The header cell is the ancestor whose parent (the header row) has several cells.
        let cell: Element = label;
        while (cell.parentElement && cell.parentElement.children.length < 2) cell = cell.parentElement;
        const headerRow = cell.parentElement;
        if (!headerRow || headerRow.querySelector(inputSel)) continue;
        const col = Array.from(headerRow.children).indexOf(cell);
        // OutSystems "Adaptive.Columns2": the header cell is "<prefix>-Column<n>"; the rows come after the whole
        // header block (climb until a following sibling holds inputs) and carry the same "-Column<n>" cells.
        const colKey = cell.id.match(/Column\d+$/)?.[0];
        let anchor: Element | null = headerRow;
        for (let k = 0; anchor && k < 5; k++, anchor = anchor.parentElement) {
          const rows: Element[] = [];
          for (let s = anchor.nextElementSibling; s; s = s.nextElementSibling) if (s.querySelector(inputSel)) rows.push(s);
          if (!rows.length) continue;
          for (const row of rows) {
            const cellInRow = (colKey && row.querySelector(`[id$="-${colKey}"]`)) || row.children[col] || row;
            const input = cellInRow.querySelector(inputSel) as HTMLElement | null;
            if (input?.id && input.getClientRects().length && !ids.includes(input.id)) ids.push(input.id);
          }
          break;
        }
      }
      return ids;
    }, header);
  }

  /** Only the active step's container is shown. */
  protected override stepBlock(_block: string): Locator {
    return this.page.locator('[data-block^="BMQ_Steps"]').filter({ visible: true }).first();
  }

  /**
   * Step 2: the map (MapComponent/OutsideBMQ.html, dblMaxArea=1) loads by itself with the corners already in the table
   * — the exploration licence's own (20260311535: 0.9 km²). Its "تأكيد" (#btnSubmit) is enabled after ~30 s; the URL
   * never changes, so the small mine "write a part, wait for the map to reload" flow hangs here (TEST 2026-12-07).
   * The corners are kept as they are, "تأكيد" is clicked, and the verdict must contain "نجاح". Then the location
   * commitments ("تطبيق على الكل").
   */
  override async fillLocation(d: SmallMiningLicenseData['location']): Promise<void> {
    const step = this.stepBlock('LicenseLocation');
    await expect(step).toBeVisible({ timeout: 150_000 });
    const ring = await this.corners();
    const area = ring.length >= 4 ? areaKm2(ring) : NaN;
    const corners = ring.map((p) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`).join(' ');
    // The map frame is normally there already; "انظر على الخريطة" only when it is not.
    const hasMap = () => this.page.frames().some((f) => /MapComponent\//.test(f.url()));
    if (!hasMap()) {
      await step.getByRole('button', { name: 'انظر على الخريطة' }).click();
      await expect.poll(hasMap, { timeout: d.mapTimeoutMs, message: 'The BMQ map did not load' }).toBe(true);
    }
    const result = await this.checkOnMap(d.mapTimeoutMs, false);
    this.attempts.push({ attempt: 1, areaKm2: +area.toFixed(4), corners, result });
    if (!/نجاح/.test(result) || /تقاطع|خارج|غير صالح|خطأ|تجاوز/.test(result)) {
      throw new NoLocationAcceptedError(`The BMQ map refused the location (${area.toFixed(3)} km²): ${result}`);
    }
    log.info(`Step 2: location ${area.toFixed(3)} km² confirmed — ${result}`);
    const applyAll = step.getByRole('button', { name: 'تطبيق على الكل', exact: true });
    if (await applyAll.isVisible().catch(() => false)) await applyAll.click();
    const unticked = step.locator('input[type=checkbox]:not(:checked)');
    for (let n = await unticked.count(); n > 0; n--) await unticked.first().check({ force: true });
    await expect(unticked).toHaveCount(0);
    await trackServerActivity(this.page).idle(800);
    log.info('Step 2: location commitments ticked');
  }
}
