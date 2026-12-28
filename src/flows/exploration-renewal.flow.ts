import { expect } from '@playwright/test';
import { assertMutationsAllowed } from '@config/index';
import { StepChange } from '@components/Wizard';
import { ExplorationRenewalData, explorationRenewalData } from '@data/exploration-renewal.data';
import { InvestorPortal } from '@pages/investor/InvestorPortal';
import { StepReport } from '@pages/investor/exploration-license/WizardStep';
import { ExplorationRenewalPage } from '@pages/investor/exploration-renewal/ExplorationRenewalPage';
import { RenewalFee, RenewalPaymentStep } from '@pages/investor/exploration-renewal/RenewalPaymentStep';
import { LicenseNotRenewableError } from '@pages/investor/exploration-renewal/RenewalRequestInfoStep';
import { createLogger } from '@utils/logger';
import { OutSystemsResponse, waitForScreenService } from '@utils/os-waits';
import { splitRules, WizardValidationError } from '@utils/validation';

const log = createLogger('Exploration Renewal');
const navLog = createLogger('Navigation');
const validationLog = createLogger('Validation');

/**
 * Next on step 1 when the licence already has an open request — a renewal draft included (VERIFIED on REFACTOR,
 * 2026-12-16: draft 78758 blocked a new renewal of licence 20260311552).
 */
const PENDING_REQUESTS = /لا يمكنك تجديد الرخصة ما دامت هناك طلبات معلقة/;

export interface RenewalSubmission {
  /** "رقم الطلب #…" of the success dialog. */
  readonly requestNumber: string;
  /** "الرقم المرجعي لنظام سداد #…" — the application-fee bill issued on submit. */
  readonly sadadReference: string;
  /** "تم إرسال طلب تجديد رخصة كشف بنجاح." */
  readonly message: string;
}

/**
 * Business flow: Exploration License RENEWAL ("تجديد رخصة الكشف"), investor side, up to the submitted request.
 *
 *   start()               "الخدمات" → search → "بدء الخدمة": "تجديد رخصة الكشف" → new renewal wizard on step 1
 *   openDraft(n)          Requests → request n → "تعديل" (continue a renewal draft)
 *   fillRequestInfo()     step 1: declarations, licence, renewal duration → Next (saves the request, returns its number)
 *   fillCurrentStep()     steps 2–9, dispatched by the wizard's own step name
 *   completeToSubmit()    fill + Next until the step holding "إرسال" (9 "الدفع": fee read, acknowledgement ticked)
 *   submit()              "إرسال" → success dialog (request number + SADAD reference); refusals raise the app's messages
 *   statusInList(n)       the request's status in the Requests list
 *
 * Every step is dispatched by its name, so a renamed or new step fails loudly instead of being guessed.
 */
export class ExplorationRenewalFlow {
  readonly page: ExplorationRenewalPage;
  private readonly payment: RenewalPaymentStep;
  private portalHomeUrl?: string;

  constructor(
    private readonly investor: InvestorPortal,
    readonly data: ExplorationRenewalData = explorationRenewalData(),
  ) {
    this.page = investor.explorationRenewal;
    this.payment = this.page.renewalPayment;
  }

  /** Fee shown on the payment step ("الدفع"), once that step was filled. */
  get fee(): RenewalFee | undefined {
    return this.payment.fee;
  }

  private get wizard() {
    return this.page.wizard;
  }

  async start(): Promise<void> {
    assertMutationsAllowed('Start Exploration License Renewal request');
    this.portalHomeUrl = this.investor.page.url();
    await this.investor.requests.open();
    await this.investor.requests.startNewRequest(this.data.serviceType);
    await this.page.expectNewLoaded();
    await this.wizard.expectActive(0);
    log.info(`Renewal wizard opened — steps: ${(await this.wizard.stepNames()).map((s, i) => `${i + 1}.${s}`).join(' | ')}`);
  }

  /** Requests list → exact request number → "تعديل" → wizard loaded on step 1. Returns the status before editing. */
  async openDraft(requestNumber: string): Promise<string> {
    const requests = this.investor.requests;
    this.portalHomeUrl = this.investor.page.url();
    await requests.open();
    await requests.find(requestNumber);
    const status = await requests.cell(requestNumber, 'الحالة');
    log.info(`Request ${requestNumber} found — type "${await requests.cell(requestNumber, 'نوع الطلب')}", status "${status}"`);
    await requests.rowAction(requestNumber, 'تعديل');
    await this.page.expectLoaded(requestNumber);
    await this.wizard.expectActive(0);
    return status;
  }

  async currentStepName(): Promise<string> {
    return this.wizard.activeName();
  }

  /** Clicks Next; when the app refuses, fails with the app's own reasons (never bypasses them). */
  async next(): Promise<StepChange> {
    const change = await this.wizard.next();
    if (!change.moved) {
      const rules = splitRules(change.errors);
      rules.forEach((r) => validationLog.warn(r));
      throw new WizardValidationError(change.from, rules);
    }
    navLog.info(`"${change.from}" saved → "${change.to}" loaded successfully`);
    return change;
  }

  /**
   * Step 1, then Next. Saving step 1 creates the request: its number is read from the ActionSave_licenseInfo answer
   * (LicenseReqId, VERIFIED on REFACTOR 2026-12-16), never from the Requests list, so parallel runs cannot mix up.
   */
  async fillRequestInfo(): Promise<{ requestNumber: string; report: StepReport }> {
    const report = await this.page.renewalInfo.fill({ licenseNumber: this.data.licenseNumber, durationYears: this.data.durationYears });
    const saved = this.investor.page.waitForResponse((r) => r.url().includes('/ActionSave_licenseInfo'), { timeout: 120_000 });
    saved.catch(() => undefined); // not awaited when Next is refused
    try {
      await this.next();
    } catch (e) {
      const pending = e instanceof WizardValidationError && e.rules.find((r) => PENDING_REQUESTS.test(r));
      if (pending) {
        throw new LicenseNotRenewableError(
          this.data.licenseNumber,
          `the app says "${pending}" — submit or delete its open request first, or continue a renewal draft with REQUEST_NUMBER=<draft>`,
        );
      }
      throw e;
    }
    const body = (await (await saved).json()) as OutSystemsResponse<{ LicenseReqId?: string | number }>;
    const requestNumber = String(body.data?.LicenseReqId ?? '');
    expect(requestNumber, 'Request number returned when step 1 was saved').toMatch(/^\d+$/);
    log.info(`Step 1 saved — renewal request ${requestNumber} for licence ${this.data.licenseNumber}`);
    return { requestNumber, report };
  }

  /** Fills the active step (2–9) with the configured data; returns what was filled vs kept. */
  async fillCurrentStep(): Promise<StepReport> {
    const name = await this.currentStepName();
    log.info(`Wizard: ${name}`);
    const p = this.page;
    const d = this.data.wizard;
    const fillers: Record<string, () => Promise<StepReport>> = {
      [p.renewalLocation.name]: () => p.renewalLocation.fill(),
      [p.renewalWorkPlan.name]: () => p.renewalWorkPlan.fill({ ...d.workPlan, attachment: d.attachment, renewal: this.data.workPlan }),
      [p.financialCapability.name]: () => p.financialCapability.fill({ ...d.financial, attachment: d.attachment }),
      [p.renewalSocialImpact.name]: () => p.renewalSocialImpact.fill({ ...d.socialImpact, attachment: d.attachment }),
      [p.renewalEnvironmentalImpact.name]: () => p.renewalEnvironmentalImpact.fill(d.environmentalImpact),
      [p.attachments.name]: () => p.attachments.fill(),
      [p.terms.name]: () => p.terms.fill(),
      [this.payment.name]: () => this.payment.fill(),
    };
    const fill = fillers[name];
    if (!fill) {
      throw new Error(
        `Renewal wizard step "${name}" is not automated — inspect it (tests/_explore/exploration-renewal.spec.ts) ` +
          'and add a step object under src/pages/investor/exploration-renewal/.',
      );
    }
    return fill();
  }

  /** The step that holds "إرسال" is reached (the submit button is shown). */
  async isOnSubmitStep(): Promise<boolean> {
    return this.wizard.submitButton.isVisible();
  }

  /** From the active step: fill it, Next, … until the step holding "إرسال" is filled. */
  async completeToSubmit(): Promise<StepReport[]> {
    const reports: StepReport[] = [];
    for (;;) {
      reports.push(await this.fillCurrentStep());
      if (await this.isOnSubmitStep()) return reports;
      await this.next();
    }
  }

  /**
   * Presses "إرسال" on "الدفع". VERIFIED on REFACTOR (2026-12-16, request 78758): the server action is
   * ActionCreateAcknowledgeAndBill (it issues the SADAD bill), then a dialog shows
   *   "تم إرسال طلب تجديد رخصة كشف بنجاح." · "سيتم تقديم طلب تجديد الرخصة الخاصة بك تلقائيًا بعد الدفع بنجاح …"
   *   "رقم الطلب #<n>" · "الرقم المرجعي لنظام سداد #<bill>" · buttons "تتبع الطلب" / "العودة إلى الصفحة الرئيسية".
   * A refused submit raises the app's own messages.
   */
  async submit(): Promise<RenewalSubmission> {
    assertMutationsAllowed('Submit Exploration License Renewal request');
    const page = this.page.page;
    const feedback = this.page.feedback;
    const errorsBefore = await feedback.of('error').count();
    // As on the issuance (TEST, request 76422): leaving before the submit call answers can leave the request a draft.
    const submitted = waitForScreenService(page, { action: 'ActionCreateAcknowledgeAndBill' }, 300_000);
    await this.wizard.submitButton.click();
    const response = await submitted;
    const body = (await response.json().catch(() => undefined)) as OutSystemsResponse<unknown> | undefined;
    if (body?.exception) throw new WizardValidationError('إرسال (Submit)', [body.exception.message ?? body.exception.name ?? 'Server exception']);
    const success = page.getByRole('dialog').filter({ visible: true }).filter({ hasText: /رقم الطلب\s*#\s*\d+/ });
    const errors = feedback.of('error').filter({ visible: true });
    await expect(success.or(errors.nth(errorsBefore)).first(), 'Submit answered (success dialog or error)').toBeVisible({ timeout: 120_000 });
    if (!(await success.count())) {
      const rejected = (await feedback.of('error').allInnerTexts()).slice(errorsBefore).map((t) => t.trim());
      rejected.forEach((e) => validationLog.warn(`Submit rejected: ${e}`));
      throw new WizardValidationError('إرسال (Submit)', rejected);
    }
    const text = (await success.innerText()).replace(/\s+/g, ' ').trim();
    const result: RenewalSubmission = {
      requestNumber: text.match(/رقم الطلب\s*#\s*(\d+)/)?.[1] ?? '',
      sadadReference: text.match(/الرقم المرجعي لنظام سداد\s*#\s*(\d+)/)?.[1] ?? '',
      message: text.match(/^(.*?بنجاح\.?)/)?.[1] ?? text,
    };
    log.info(`Submitted — request ${result.requestNumber}, SADAD reference ${result.sadadReference || '(none)'}: "${result.message}"`);
    return result;
  }

  /** The request's status and type in the Requests list. */
  async statusInList(requestNumber: string): Promise<{ status: string; type: string }> {
    if (this.portalHomeUrl) await this.investor.page.goto(this.portalHomeUrl);
    const requests = this.investor.requests;
    await requests.open();
    await requests.find(requestNumber);
    const status = await requests.cell(requestNumber, 'الحالة');
    const type = await requests.cell(requestNumber, 'نوع الطلب');
    log.info(`Request ${requestNumber} (${type}) status: "${status}"`);
    return { status, type };
  }
}
