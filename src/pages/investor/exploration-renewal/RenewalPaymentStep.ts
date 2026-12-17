import { expect, Locator } from '@playwright/test';
import { WizardStep } from '../exploration-license/WizardStep';

/** What the payment step announces before submission. */
export interface RenewalFee {
  /** "رسوم تقديم الرخصة" (SAR). */
  readonly applicationFee: number;
  /** "رمز السداد للمدفوعات الحكومية", e.g. "116". */
  readonly billerCode: string;
  /** "سيتم إلغاء طلبك إذا لم يتم الدفع خلال N ايام". */
  readonly payWithinDays: number;
}

/**
 * Step 9 "الدفع" of the RENEWAL wizard — the last step, holding "إرسال" (b6-Submit).
 *
 * VERIFIED on REFACTOR (2026-12-16, draft 78758), block Payments.Payment (DataActionGet_SLA_and_AppFees →
 * SLA 7, AppFees 5000): "رمز السداد للمدفوعات الحكومية #116", "رسوم تقديم الرخصة 5000", the warning
 * "سيتم إلغاء طلبك إذا لم يتم الدفع خلال 7 ايام", one acknowledgement checkbox
 * "أقر بمعرفتي أن رسوم تقديم الطلب غير مستردة في حالة رفض الطلب أو إلغاءه." and the note that the SADAD reference
 * appears only after submission. Nothing is paid here: the step reads the fee and ticks the acknowledgement.
 */
export class RenewalPaymentStep extends WizardStep<void> {
  readonly name = 'الدفع';
  fee?: RenewalFee;

  private get section(): Locator {
    return this.block('Payments.Payment');
  }

  async expectLoaded(): Promise<void> {
    await expect(this.section).toContainText('رسوم تقديم الرخصة', { timeout: 60_000 });
  }

  /** Fee, biller code and payment deadline as shown on the step. */
  async readFee(): Promise<RenewalFee> {
    const text = (await this.page.locator('body').innerText()).replace(/\s+/g, ' ');
    const number = (re: RegExp) => Number(text.match(re)?.[1]?.replace(/,/g, '') ?? NaN);
    return {
      applicationFee: number(/رسوم تقديم الرخصة\s*([\d,.]+)/),
      billerCode: text.match(/رمز السداد للمدفوعات الحكومية\s*#?\s*(\d+)/)?.[1] ?? '',
      payWithinDays: number(/خلال\s*(\d+)\s*ايام/),
    };
  }

  protected async fillStep(): Promise<void> {
    this.fee = await this.readFee();
    this.note(`رسوم تقديم الرخصة ${this.fee.applicationFee} · رمز السداد #${this.fee.billerCode} · الدفع خلال ${this.fee.payWithinDays} أيام`);
    const acknowledgement = this.section.getByRole('checkbox');
    await expect(acknowledgement, 'One non-refundable-fee acknowledgement').toHaveCount(1);
    if (await acknowledgement.isChecked()) return this.record('إقرار عدم استرداد رسوم تقديم الطلب', 'kept');
    await acknowledgement.check();
    await expect(acknowledgement).toBeChecked();
    this.record('إقرار عدم استرداد رسوم تقديم الطلب', 'filled');
  }
}
