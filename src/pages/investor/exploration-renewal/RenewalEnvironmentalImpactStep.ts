import { expect } from '@playwright/test';
import { EnvironmentalImpactStep } from '../exploration-license/EnvironmentalImpactStep';

/**
 * Step 6 "دراسة الأثر البيئي" of the RENEWAL wizard — the issuance's "خطة الأثر البيئي" blocks under a new name.
 *
 * VERIFIED on REFACTOR (2026-12-16, draft 78758): the obligations list renders its FIRST row off-screen
 * (inline style "position: absolute; top: -10000px"), so its checkbox cannot be clicked ("element is outside of
 * the viewport"). The section's own "تطبيق على الكل" ([id$=ApplyAll]) ticks every obligation, that row included.
 */
export class RenewalEnvironmentalImpactStep extends EnvironmentalImpactStep {
  override readonly name = 'دراسة الأثر البيئي';

  protected override async fillObligations(): Promise<void> {
    const obligations = this.section('ApplicantObligations');
    const unchecked = obligations.getByRole('checkbox', { checked: false });
    if (!(await unchecked.count())) return this.record('التزامات/تعهدات مقدم الطلب', 'kept');
    await obligations.locator('button[id$="ApplyAll"]').click();
    await expect(unchecked, 'Every applicant obligation is ticked').toHaveCount(0);
    this.record('التزامات/تعهدات مقدم الطلب', 'filled');
  }
}
