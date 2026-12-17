import { expect, Locator } from '@playwright/test';
import { MultiSelect } from '@components/MultiSelect';
import { SURPLUS_EXTENSION_TYPES, SurplusExtensionData, SurplusExtensionType } from '@data/surplus-extension.data';
import { createLogger } from '@utils/logger';
import { trackServerActivity } from '@utils/os-waits';
import { SurplusLicensePage } from './SurplusLicensePage';

const log = createLogger('SurplusExtension');

/** The read-only notice on step 2 of the extension. */
const READ_ONLY_NOTICE = /لا يمكن تعديلها/;

export interface SurplusLicenceSummary {
  readonly licence: string;
  /** "المنطقة", "تاريخ اصدار الرخصة", "تاريخ إنتهاء الرخصة", "مساحة الرخصة" … as shown under "رخص فائض الخام النشطة". */
  readonly details: string[];
}

export interface ReadOnlyLocation {
  readonly locationType: string;
  readonly controls: number;
  readonly coordinates: number;
}

/**
 * "تمديد رخصة فائض خام" (Surplus Mineral Ores Extension) — investor wizard on the issuance's screen
 * (/Surplus_Mineral_Issuance/SurplusMineralIssuance?…&LicenseTypeId=28). Same 4 steps as the issuance.
 * Probed on TEST 2026-11-26 (licence 20260950069, from request 78104):
 *   step 1 (data-block SurplusExtenstionStep.LicenseInformationExtenstion): applicant info · "رخص فائض الخام النشطة"
 *          (select LicenseDropdown — the company's active surplus licences; choosing one shows its number, region,
 *          dates and area and fills the national address, locked) · "مدة الرخصة" · "نوع التمديد" (Virtual-Select:
 *          unused → the licence's minerals, each "كمية <m>" locked + "كمية <m> الغير مستغلة" (…Input_Wells_Amount3);
 *          new → "كميات/خامات جديدة" minerals multi-select, a "كمية <m>" per mineral (…Input_Wells_Amount2) and the
 *          totals) · 3 required attachments · 6 "التعهدات";
 *   step 2 "موقع الرخصة": READ-ONLY — "جميع البيانات المعروضة أدناه هي من الطلب الأصلي … ولا يمكن تعديلها": the original
 *          location type, its details and attachments, and the coordinates, every control disabled, no upload, no map;
 *   step 3 "المرفقات": optional extra attachments; step 4 "الشروط والأحكام": as in the issuance.
 * A licence with several minerals has an open issue on TEST (2026-11-26) — use a 2-mineral licence for now.
 */
export class SurplusExtensionPage extends SurplusLicensePage {
  private get s1(): Locator {
    return this.page.locator('[data-block="SurplusExtenstionStep.LicenseInformationExtenstion"]');
  }

  private get licencePicker(): Locator {
    return this.s1.locator('select[id$="LicenseDropdown"]');
  }

  override async expectNewLoaded(): Promise<void> {
    await this.page.waitForURL(/\/SurplusMineralIssuance\?.*LicenseTypeId=28/, { timeout: 60_000 });
    await expect(this.licencePicker, '"رخص فائض الخام النشطة" on step 1').toBeVisible({ timeout: 150_000 });
    await trackServerActivity(this.page).idle(1_000, 120_000);
  }

  /** Licence numbers offered in "رخص فائض الخام النشطة" (the placeholder "رخصة فائض" left out). */
  async licences(): Promise<string[]> {
    const options = (await this.licencePicker.locator('option').allInnerTexts()).map((t) => t.trim());
    return options.filter((o) => /^\d+$/.test(o));
  }

  /** Chooses the licence ('' = the most recent one offered) and returns what the screen shows about it. */
  async chooseLicence(licence: string): Promise<SurplusLicenceSummary> {
    const offered = await this.licences();
    if (!offered.length) throw new Error('"رخص فائض الخام النشطة" offers no licence to extend for this applicant.');
    const chosen = licence || offered[offered.length - 1];
    if (!offered.includes(chosen)) throw new Error(`Licence ${chosen} is not offered for extension. Offered: ${offered.join(', ')}`);
    const activity = trackServerActivity(this.page);
    await this.licencePicker.selectOption({ label: chosen });
    await activity.idle(1_000, 120_000);
    const card = this.page.locator('[data-block="SurplusExtenstionStep.ActiveLisenceInformation"]');
    await expect(card, `Details of licence ${chosen}`).toContainText(chosen, { timeout: 60_000 });
    // The national address is carried over from the licence, locked.
    await expect(this.s1.locator('input[id$="InputCityName2"]')).not.toHaveValue('', { timeout: 30_000 });
    const lines = (await card.innerText()).split('\n').map((l) => l.trim()).filter(Boolean);
    const start = lines.indexOf('رقم الرخصة');
    const details = start >= 0 ? lines.slice(start) : lines;
    log.info(`Licence ${chosen}: ${details.join(' · ')}`);
    return { licence: chosen, details };
  }

  /**
   * Step 1 after the licence: duration, extension type and its quantities, the 3 attachments, the declarations.
   * Returns the quantities entered, per mineral.
   */
  async fillExtension(d: SurplusExtensionData, type: SurplusExtensionType): Promise<{ mineral: string; quantity: string }[]> {
    let activity = trackServerActivity(this.page);
    await this.s1.locator('select[id$="LicenseDurationDropdown"]').selectOption({ label: d.duration });
    await activity.idle();

    const label = SURPLUS_EXTENSION_TYPES[type];
    const types = new MultiSelect(this.page.locator('[data-block="SurplusExtenstionStep.ExtensionTypes_DDL"] [role=combobox]').first());
    if (!(await types.selected()).includes(label)) {
      activity = trackServerActivity(this.page);
      await types.select([label]);
      await activity.idle();
    }
    log.info(`"نوع التمديد": ${label}`);

    const entered = type === 'unused' ? await this.fillUnusedQuantities(d.unusedQuantity) : await this.fillNewMinerals(d);
    const uploaded = await this.uploadAllIn(this.s1, d.attachment);
    log.info(`Step 1: ${uploaded} attachment(s) uploaded`);
    const declarations = await this.tickDeclarations(this.s1);
    log.info(`Step 1: ${declarations} declaration(s) ticked`);
    return entered;
  }

  /** 'unused': "كمية <m> الغير مستغلة" for every mineral of the licence (its licensed quantity stays locked). */
  private async fillUnusedQuantities(quantity: string): Promise<{ mineral: string; quantity: string }[]> {
    const unused = this.s1.locator('input[id$="Input_Wells_Amount3"]').filter({ visible: true });
    await expect(unused.first(), '"الكمية الغير مستغلة" rows for the licence minerals').toBeVisible({ timeout: 30_000 });
    const rows = await unused.evaluateAll((inputs) =>
      inputs.map((input) => {
        // The row = smallest ancestor that also holds the locked licensed quantity (…Input_Wells_Amount).
        let row: HTMLElement | null = input.parentElement;
        while (row && !row.querySelector('input[id$="Input_Wells_Amount"]')) row = row.parentElement;
        const licensed = row?.querySelector<HTMLInputElement>('input[id$="Input_Wells_Amount"]');
        // The label "كمية <m>" sits outside the inputs' own container: climb until it is included.
        let labelled: HTMLElement | null = row;
        while (labelled && !/كمية\s/.test(labelled.textContent ?? '') && labelled.parentElement) labelled = labelled.parentElement;
        const mineral = (labelled?.textContent ?? '').replace(/\s+/g, ' ').match(/كمية\s+(.+?)\s*طن/)?.[1]?.trim() ?? '';
        return { mineral, licensed: licensed?.value ?? '', locked: !!licensed?.disabled };
      }),
    );
    const entered: { mineral: string; quantity: string }[] = [];
    for (const [i, row] of rows.entries()) {
      expect(row.locked, `Licensed quantity of "${row.mineral}" is locked`).toBe(true);
      // Never more than what the licence allows.
      const value = row.licensed && Number(quantity) > Number(row.licensed) ? row.licensed : quantity;
      const input = unused.nth(i);
      await input.fill(value);
      await this.page.keyboard.press('Tab');
      log.info(`"${row.mineral}": licensed ${row.licensed} t, unused ${value} t`);
      entered.push({ mineral: row.mineral, quantity: value });
    }
    await trackServerActivity(this.page).idle();
    return entered;
  }

  /** 'new': "كميات/خامات جديدة" minerals and a quantity for each (raised to a mineral's minimum when asked). */
  private async fillNewMinerals(d: SurplusExtensionData): Promise<{ mineral: string; quantity: string }[]> {
    if (!d.newMinerals.length) throw new Error('newMinerals is empty — the "new" extension type needs at least one mineral.');
    this.quantities.length = 0;
    await this.chooseMinerals(this.s1, d.newMinerals, 'input[id$="Input_Wells_Amount2"]');
    return [...this.quantities];
  }

  /**
   * Step 2 "موقع الرخصة" must be read-only: the notice, every visible control disabled, no attachment slot, no map.
   * Returns what it shows.
   */
  async expectLocationReadOnly(): Promise<ReadOnlyLocation> {
    const s2 = this.step('LicenseLocation');
    await expect(s2).toBeVisible({ timeout: 60_000 });
    await expect(s2, 'Step 2 says its data comes from the original request and cannot be changed').toContainText(READ_ONLY_NOTICE);
    const controls = s2.locator('input:not([type=hidden]), textarea, select').filter({ visible: true });
    const count = await controls.count();
    expect(count, 'Step 2 shows the original location data').toBeGreaterThan(0);
    const editable = await controls.evaluateAll((els) =>
      els.filter((e) => !(e as HTMLInputElement).disabled && !(e as HTMLInputElement).readOnly).map((e) => e.id || e.tagName),
    );
    expect(editable, 'Every control on step 2 is read-only').toEqual([]);
    await expect(s2.locator('input[type=file]'), 'No attachment slot on step 2').toHaveCount(0);
    await expect(s2.getByRole('button', { name: /انظر على الخريطة/ }), 'No map on step 2').toHaveCount(0);
    // The checked radio's own label — climbing only while the container holds that single radio.
    const locationType = await s2.locator('input[type=radio]:checked').first().evaluate((r) => {
      const byFor = r.id ? document.querySelector(`label[for="${r.id}"]`)?.textContent : '';
      if (byFor?.trim()) return byFor.trim();
      let box: HTMLElement | null = r.parentElement;
      while (box?.parentElement && box.parentElement.querySelectorAll('input[type=radio]').length === 1) box = box.parentElement;
      return (box?.textContent ?? '').trim();
    }).catch(() => '');
    const coordinates = await s2.locator('input[id$="-X_DG"]').count();
    log.info(`Step 2 read-only: ${count} control(s) disabled, location type "${locationType}", ${coordinates} coordinate point(s)`);
    return { locationType, controls: count, coordinates };
  }
}
