import { expect, Page } from '@playwright/test';
import { trackServerActivity } from '@utils/os-waits';
import { ExplorationLicensePage } from '../exploration-license/ExplorationLicensePage';
import { RenewalEnvironmentalImpactStep } from './RenewalEnvironmentalImpactStep';
import { RenewalLocationStep } from './RenewalLocationStep';
import { RenewalPaymentStep } from './RenewalPaymentStep';
import { RenewalRequestInfoStep } from './RenewalRequestInfoStep';
import { RenewalSocialImpactStep } from './RenewalSocialImpactStep';
import { RenewalWorkPlanStep } from './RenewalWorkPlanStep';

/**
 * Exploration License RENEWAL wizard ("تجديد رخصة الكشف").
 *
 * VERIFIED on REFACTOR (2026-12-16, investor2): the SAME OutSystems wizard as the issuance
 * (/Licenses_Explorations/Exploration_License, block MainFlow.New_Exploration_Request), opened with LicenseTypeId=3 on REFACTOR, 23 on UAT:
 *   1 معلومات الطلب (renewal blocks — RenewalRequestInfoStep) · 2 موقع الطلب (the licence's coordinates, read-only) ·
 *   3 خطة العمل و الانفاق · 4 إثبات القدرة المالية · 5 دراسة الأثر الاجتماعي · 6 دراسة الأثر البيئي ·
 *   7 المرفقات · 8 الشروط والأحكام · 9 الدفع (fee + acknowledgement + "إرسال" — RenewalPaymentStep)
 * Steps 3–8 use the issuance blocks, so the issuance step objects are reused (steps 5–6 are only renamed).
 */
export class ExplorationRenewalPage extends ExplorationLicensePage {
  constructor(page: Page) {
    super(page);
  }

  get renewalInfo() {
    return new RenewalRequestInfoStep(this.page);
  }

  get renewalLocation() {
    return new RenewalLocationStep(this.page);
  }

  get renewalWorkPlan() {
    return new RenewalWorkPlanStep(this.page);
  }

  get renewalSocialImpact() {
    return new RenewalSocialImpactStep(this.page);
  }

  get renewalEnvironmentalImpact() {
    return new RenewalEnvironmentalImpactStep(this.page);
  }

  get renewalPayment() {
    return new RenewalPaymentStep(this.page);
  }

  /**
   * A NEW renewal wizard (no request number yet) is open on step 1. The LicenseTypeId differs per environment
   * (REFACTOR 3, UAT 23 — 2026-12-16), so the renewal is recognised by its heading "طلب تجديد رخصة إستكشاف".
   */
  override async expectNewLoaded(): Promise<void> {
    const activity = trackServerActivity(this.page);
    await this.page.waitForURL(/Exploration_License\?.*LicenseTypeId=\d+/, { waitUntil: 'commit', timeout: 150_000 });
    await expect(this.page.getByText(/طلب تجديد رخصة (إ|ا)ستكشاف/).first()).toBeVisible({ timeout: 150_000 });
    await expect(this.wizard.steps.first()).toBeVisible({ timeout: 150_000 });
    await expect(this.wizard.nextButton).toBeVisible();
    await activity.idle();
  }
}
