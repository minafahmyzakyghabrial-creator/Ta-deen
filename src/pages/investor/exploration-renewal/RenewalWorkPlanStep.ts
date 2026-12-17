import path from 'path';
import { expect, Locator } from '@playwright/test';
import { ExplorationLicenseData } from '@data/exploration-license.data';
import { trackServerActivity } from '@utils/os-waits';
import { inlineErrors } from '@utils/validation';
import { StepReport } from '../exploration-license/WizardStep';
import { WorkPlanStep } from '../exploration-license/WorkPlanStep';

/** Texts of the renewal-only popups of step 3. */
export interface RenewalWorkPlanTexts {
  /** "المبررات الفنية" rows (each popup: *المرفق + *الوصف). "مبررات أخرى" is optional: '' = not added. */
  readonly generalInformation: string;
  readonly explorationActivities: string;
  readonly otherJustifications: string;
  /** "وصف خطة العمل" rows (each popup: *الوصف only). */
  readonly explorationObjectives: string;
  readonly meansOfAchieving: string;
}

type Data = ExplorationLicenseData['workPlan'] & { attachment: string; renewal: RenewalWorkPlanTexts };

/**
 * Step 3 "خطة العمل و الانفاق" of the RENEWAL wizard.
 *
 * VERIFIED on REFACTOR (2026-12-16, draft 78758) — same block as the issuance except two sections:
 *   - المبررات الفنية (TechnicalJustification): three rows, each with its own "إضافة" popup
 *       معلومات عامة حول تجديد رخصة الكشف* · وصف أنشطة الكشف* · مبررات أخرى
 *     popup = file input (*المرفق) + textarea [id$=TextArea_Description] (*الوصف) + save [id$=SubmitData];
 *   - وصف خطة العمل (WorkPlanDescription): اهداف الكشف* · وسائل تحقيق أهداف الاستكشاف*, popup = *الوصف only.
 *   No "طبيعة عمليات الكشف", field-survey radio, field report or land ownership.
 * The popups carry TWO "إضافة" buttons (the uploader's and the save), so AddRowDialog — which treats two buttons
 * as a line-based popup — is not used here; the save button is addressed by its id.
 * Expenditure tables, drilling, rehabilitation, timeline and declarations are the issuance's (WorkPlanStep).
 */
export class RenewalWorkPlanStep extends WorkPlanStep {
  private texts!: RenewalWorkPlanTexts;

  override async expectLoaded(): Promise<void> {
    await expect(this.section('TechnicalJustification')).toBeVisible({ timeout: 60_000 });
    await expect(this.section('ApplicantsDeclaration')).toBeVisible();
  }

  override async fill(data: Data): Promise<StepReport> {
    this.texts = data.renewal;
    return super.fill(data);
  }

  /**
   * "المبررات الفنية" rows by their container widget ids (VERIFIED on REFACTOR, 2026-12-16). Each container holds the
   * heading and, below it, either the row's "إضافة" or — once an entry was added — its list ([id*=ListTable]).
   */
  private justificationRow(widget: string): Locator {
    return this.section('TechnicalJustification').locator(`[id$="-${widget}"]`);
  }

  /**
   * "وصف خطة العمل" rows have no container: both headings and both slots are siblings inside ONE div, so the slot is
   * the element right after the heading's own div (the "إضافة" button, or the entry list once added).
   */
  private descriptionSlot(heading: string): Locator {
    return this.section('WorkPlanDescription')
      .locator('div')
      .filter({ has: this.page.locator('span', { hasText: new RegExp(`^\\s*${heading}\\s*$`) }) })
      .last()
      .locator('xpath=following-sibling::*[1]');
  }

  /**
   * Adds the row's single entry unless it already has one (the "إضافة" button is then replaced by the entry list).
   * `attachment` is uploaded when the popup has a file input.
   */
  private async addEntry(slot: Locator, heading: string, text: string, attachment?: string): Promise<void> {
    if (!text) return this.note(`${heading}: optional — not added`);
    // Entries show their description in span[title] (the headings carry no title); the slot may BE the list.
    const entries = slot.locator('span[title]');
    if (await entries.count()) {
      const existing = (await entries.allInnerTexts()).map((t) => t.trim());
      if (!existing.includes(text)) this.note(`${heading}: kept the existing entry "${existing.join(' | ')}" (configured: "${text}")`);
      return this.record(heading, 'kept');
    }
    // The slot may BE the button: "اهداف الكشف"'s "إضافة" follows its heading unwrapped (REFACTOR 78805, 2026-12-17).
    // The popup's uploader loads its settings (DataActionFetchData, ServiceAPIGetAttchmentFile_Size) after it opens; a
    // file set before they return is refused — Is_File_Extension_Valid true, Is_Success false (REFACTOR 78805, 2026-12-17).
    const opening = trackServerActivity(this.page);
    await slot.locator('xpath=self::button | .//button').filter({ hasText: /^\s*إضافة\s*$/ }).first().click();
    const popup = this.page.getByRole('dialog').filter({ visible: true }).last();
    await expect(popup, `"${heading}" popup`).toBeVisible();
    await expect(popup, `"${heading}" popup title`).toContainText(heading);
    await opening.idle();
    const file = popup.locator('input[type=file]');
    if (attachment && (await file.count())) {
      const activity = trackServerActivity(this.page);
      await file.first().setInputFiles(attachment);
      await activity.idle();
      // The uploader shows the file name once stored (its input may stay in the DOM).
      await expect(popup, `"${heading}" attachment uploaded`).toContainText(path.basename(attachment), { timeout: 30_000 });
    }
    const description = popup.locator('textarea[id$="TextArea_Description"]');
    await description.fill(text);
    await description.blur();
    // Line-based: the inner "إضافة" (type=submit) adds the attachment + description as a line; SubmitData saves.
    await popup.locator('button[type=submit]').filter({ hasText: 'إضافة' }).first().click();
    await expect(popup, `"${heading}": the line was added to the popup`).toContainText(text, { timeout: 15_000 });
    const addLineErrors = await inlineErrors(popup);
    if (addLineErrors.length) throw new Error(`"${heading}" popup refused the line: ${addLineErrors.join(' | ')}`);
    await popup.locator('button[id$="SubmitData"]').click();
    const closed = await popup.waitFor({ state: 'hidden', timeout: 10_000 }).then(() => true, () => false);
    if (!closed) {
      const errors = await inlineErrors(popup);
      throw new Error(`"${heading}" popup refused: ${errors.join(' | ') || 'it stayed open (no message recognised)'}`);
    }
    await expect(entries.filter({ hasText: text }), `"${heading}" entry listed`).toHaveCount(1);
    this.record(heading, 'filled');
  }

  protected override async fillTechnicalJustification(d: Data): Promise<void> {
    const t = this.texts;
    await this.addEntry(this.justificationRow('GeneralInformation'), 'معلومات عامة حول تجديد رخصة الكشف', t.generalInformation, d.attachment);
    await this.addEntry(this.justificationRow('DescriptionOfTheExplorationActivities'), 'وصف أنشطة الكشف', t.explorationActivities, d.attachment);
    await this.addEntry(this.justificationRow('OtherJustifications'), 'مبررات أخرى', t.otherJustifications, d.attachment);
  }

  protected override async fillWorkPlanDescription(): Promise<void> {
    await this.addEntry(this.descriptionSlot('اهداف الكشف'), 'اهداف الكشف', this.texts.explorationObjectives);
    await this.addEntry(this.descriptionSlot('وسائل تحقيق أهداف الاستكشاف'), 'وسائل تحقيق أهداف الاستكشاف', this.texts.meansOfAchieving);
  }
}
