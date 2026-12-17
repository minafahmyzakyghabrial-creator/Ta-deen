import { expect, Locator } from '@playwright/test';
import { FeedbackMessage } from '@components/FeedbackMessage';
import { escapeRegExp } from '@utils/field-helper';
import { trackServerActivity } from '@utils/os-waits';
import { WizardStep } from '../exploration-license/WizardStep';

export interface RenewalRequestInfo {
  /** Exact licence number chosen in "رخص الكشف السارية". */
  readonly licenseNumber: string;
  /** "مدة تجديد الرخصة (سنوياً)": '1' … '5'. */
  readonly durationYears: string;
}

/** The licence is not offered in "رخص الكشف السارية" (not owned, not active, or expiring too soon). */
export class LicenseNotRenewableError extends Error {
  constructor(licenseNumber: string, reason: string) {
    super(
      `Licence ${licenseNumber} cannot be renewed: ${reason}. ` +
        'Configure another licence (test-data/<env>/exploration-renewal.json or RENEWAL_LICENSE_NUMBER). No other licence is chosen automatically.',
    );
    this.name = 'LicenseNotRenewableError';
  }
}

/**
 * Step 1 "معلومات الطلب" of the RENEWAL wizard (/Licenses_Explorations/Exploration_License?IsView=false&LicenseTypeId=3).
 *
 * VERIFIED on REFACTOR (2026-12-16, investor2, licence 20260311552). Same wizard module as the new licence, with
 * renewal blocks in step 1:
 *   - التحقق من الأهلية + معلومات الشركة: read-only;
 *   - التصريحات (StepOne_CompanyInfo_UIFlow.LicenseInformation_Declaration): 4 checkboxes + "تطبيق على الكل";
 *   - معلومات الرخصة (Renew_LicenseInformation): Virtual-Select "رخص الكشف السارية" (DataActionFetchActiveLicenses;
 *     hint: only active licences with more than N days left — DataActionGetRenewalRemainigDays). The list is
 *     virtualised (10 rendered), so the number is typed into its search box. Choosing one fires
 *     ActionCheckLicenseHasActiveReneweRequest and shows رقم الرخصة / فئة / المنطقة / dates;
 *   - المدة والمعادن (Renew_DurationMinerals): <select> "مدة تجديد الرخصة (سنوياً)" 1–5; the minerals are the
 *     licence's own (read-only text, DataActionGetListOfMinerals).
 * No category, mining complex or geology expert on a renewal.
 */
export class RenewalRequestInfoStep extends WizardStep<RenewalRequestInfo> {
  readonly name = 'معلومات الطلب';

  private get declarations(): Locator {
    return this.block('StepOne_CompanyInfo_UIFlow.LicenseInformation_Declaration');
  }

  private get licenseBlock(): Locator {
    return this.block('StepOne_CompanyInfo_UIFlow.Renew_LicenseInformation');
  }

  private get licenseSelect(): Locator {
    return this.licenseBlock.locator('.vscomp-ele-wrapper').first();
  }

  private get durationSelect(): Locator {
    return this.page.locator('select[id$="LicenseDurationDropdown"]');
  }

  async expectLoaded(): Promise<void> {
    await expect(this.licenseSelect).toBeVisible({ timeout: 150_000 });
    await expect(this.durationSelect).toBeVisible();
  }

  /** The licence details shown after selection (رقم الرخصة, فئة, المنطقة, dates), as one line. */
  async licenseDetails(): Promise<string> {
    return (await this.licenseBlock.innerText()).replace(/\s+/g, ' ').trim();
  }

  /** The licence's minerals shown under "المعادن" (read-only on a renewal). */
  async minerals(): Promise<string> {
    const text = (await this.block('StepOne_CompanyInfo_UIFlow.Renew_DurationMinerals').innerText()).replace(/\s+/g, ' ');
    return text.match(/المعادن\s*(.*)$/)?.[1]?.trim() ?? '';
  }

  private async selectLicense(licenseNumber: string): Promise<void> {
    const current = (await this.licenseSelect.innerText()).trim();
    if (current === licenseNumber) return this.record(`رخص الكشف السارية = ${licenseNumber}`, 'kept');
    await this.licenseSelect.locator('.vscomp-toggle-button').click();
    const boxId = await this.licenseSelect.getAttribute('aria-controls');
    const box = this.page.locator(`[id="${boxId}"]`);
    const search = box.locator('input.vscomp-search-input');
    await search.fill(licenseNumber);
    const option = box.locator('.vscomp-option').filter({ hasText: new RegExp(`^\\s*${escapeRegExp(licenseNumber)}\\s*$`) });
    if (!(await option.first().waitFor({ state: 'attached', timeout: 10_000 }).then(() => true, () => false))) {
      await search.fill('');
      await this.page.keyboard.press('Escape');
      throw new LicenseNotRenewableError(licenseNumber, 'it is not listed in "رخص الكشف السارية" for this investor');
    }
    const activity = trackServerActivity(this.page);
    await option.first().click();
    await activity.idle();
    await expect(this.licenseBlock, 'Selected licence details').toContainText(new RegExp(`رقم الرخصة\\s*${licenseNumber}`), { timeout: 30_000 });
    // ActionCheckLicenseHasActiveReneweRequest: a licence with a renewal in progress is refused with an error toast.
    const errors = new FeedbackMessage(this.page).of('error').filter({ visible: true });
    if (await errors.count()) throw new LicenseNotRenewableError(licenseNumber, (await errors.allInnerTexts()).join(' | '));
    this.record(`رخص الكشف السارية = ${licenseNumber}`, 'filled');
  }

  protected async fillStep(d: RenewalRequestInfo): Promise<void> {
    const unchecked = this.declarations.getByRole('checkbox', { checked: false });
    if (await unchecked.count()) {
      await this.page.getByRole('button', { name: 'تطبيق على الكل', exact: true }).filter({ visible: true }).first().click();
      await expect(unchecked).toHaveCount(0);
      this.record('التصريحات', 'filled');
    } else this.record('التصريحات', 'kept');

    await this.selectLicense(d.licenseNumber);

    const chosen = await this.durationSelect.evaluate((el: HTMLSelectElement) => el.selectedOptions[0]?.text.trim() ?? '');
    if (chosen === d.durationYears) this.record(`مدة تجديد الرخصة = ${d.durationYears}`, 'kept');
    else {
      await this.durationSelect.selectOption({ label: d.durationYears });
      this.record(`مدة تجديد الرخصة = ${d.durationYears}`, 'filled');
    }
    this.note(`Licence: ${await this.licenseDetails()} — minerals: ${(await this.minerals()) || '(none shown)'}`);
  }
}
