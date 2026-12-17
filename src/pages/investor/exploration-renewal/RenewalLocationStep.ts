import { expect, Locator } from '@playwright/test';
import { WizardStep } from '../exploration-license/WizardStep';

/**
 * Step 2 "موقع الطلب" of the RENEWAL wizard — the licence's own coordinates, read-only.
 *
 * VERIFIED on REFACTOR (2026-12-16, licence 20260311552): the coordinate table (X/Y degree-minute-second inputs,
 * one row per vertex, ids …-X_DG2 / -Y_DG2 …) is rendered DISABLED, no upload / map controls are shown, and Next
 * moves on without any input. Nothing is filled; the step asserts that the location is shown and cannot be edited.
 */
export class RenewalLocationStep extends WizardStep<void> {
  readonly name = 'موقع الطلب';

  private get coordinates(): Locator {
    return this.page.locator('input[id$="-X_DG2"], input[id$="-Y_DG2"]').filter({ visible: true });
  }

  async expectLoaded(): Promise<void> {
    await expect(this.coordinates.first()).toBeVisible({ timeout: 150_000 });
  }

  protected async fillStep(): Promise<void> {
    const total = await this.coordinates.count();
    const editable = await this.coordinates.evaluateAll((els) => els.filter((e) => !(e as HTMLInputElement).disabled).length);
    expect(editable, 'Renewal location: the licence coordinates are read-only').toBe(0);
    this.record(`الإحداثيات (${total / 2} vertices, read-only — the licence's location)`, 'kept');
  }
}
