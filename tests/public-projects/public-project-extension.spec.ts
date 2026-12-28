import { expect, test } from '@fixtures/test';
import { EnvName, getEnvName, getRequestNumber, readVar, UserKey } from '@config/index';
import { ApprovalWorkflow } from '@flows/approval-workflow.flow';

/**
 * Run settings for this file.
 *
 *   env           → environment this file runs on; overrides TEST_ENV. Only AUTHORISED_ENVS may run it
 *                   (it submits a real request); 'prod' is refused.
 *   request       → '' : the investor submits a NEW extension request, then the approvals run on it;
 *                   '<number>' : skip the investor wizard and continue the approvals of that request.
 *                   REQUEST_NUMBER overrides it per run.
 *   investor      → investor who owns the licence ('investor2', 'investor3', …).
 *   employee      → employee who answers the employee tasks ('employee1', …).
 *   licence       → licence number to extend; '' = the first offered licence that has no pending request.
 *                   LICENCE_NUMBER overrides it per run:  $env:LICENCE_NUMBER="20261000097"; npm run test:public-project:extension
 *   extendByMonths→ new contract end / licence expiry = the licence's earliest allowed date + this many months.
 *   quarryDepthM  → step 3 "أقصى عمق للمحجر (م)" (metres); '' = keep the value carried over from the licence.
 */
const RUN: { env: EnvName; request: string; investor: UserKey; employee: UserKey; licence: string; extendByMonths: number; quarryDepthM: string } = {
  env: 'test',
  request: '',
  investor: 'investor3',
  employee: 'employee1',
  licence: '20261000097',
  extendByMonths: 1,
  quarryDepthM: '10',
};

const SERVICE = 'تمديد رخصة مواد بناء للمشاريع العامة خارج نطاق المشروع';
/** Uploaded into every empty attachment slot of steps 3–5 (step 2's locations are read-only). */
const ATTACHMENT = 'test-data/attachments/sample.pdf';

/** Environments where submitting real requests is allowed. */
const AUTHORISED_ENVS: readonly EnvName[] = ['test', 'refactor', 'uat'];

if (RUN.env === 'prod') throw new Error('public-project-extension.spec.ts must never run on PROD.');
process.env.TEST_ENV = RUN.env;
test.use({ investorUser: RUN.investor, employeeUser: RUN.employee });

/**
 * "تمديد رخصة مواد بناء للمشاريع العامة خارج نطاق المشروع" — investor extends an existing licence:
 *
 * Investor submits (skipped when RUN.request / REQUEST_NUMBER is set):
 *   1. "الخدمات" → search the service → "بدء الخدمة" → 6-step wizard (Licenses_PublicProjects, LicenseTypeId=42)
 *   2. معلومات الرخصة: choose the licence (searched in the list — it renders only ~10), new contract end and
 *      licence expiry (after the current end), declarations — a licence with an open request is skipped
 *   3. Steps 2–5: declarations, empty attachment slots, Next (fails with the app's own rules if a step needs more);
 *      step 3 "خطة العمل والإنفاق" also gets RUN.quarryDepthM in "أقصى عمق للمحجر (م)"
 *   4. الشروط والأحكام → "إرسال" → request number from the success dialog; the request is no longer a draft
 * Then the employee approvals ↔ investor tasks (state-driven, as in the issuance spec) until the request completes.
 * Seen on TEST (77793, 2026-11-22): نظم المعلومات الجغرافية → مراجعة نظم المعلومات الجغرافية → تقييم الطلب →
 * investor الضمان المالي + رسوم تقديم الطلب → تقييم الضمان المالي · تقييم الامتثال · التقييم المالي · تقييم القدرة الفنية ·
 * مهمة تقييم الاستدامة (+ حالة التصريح البيئي) → مهمة المراجعة العامة → المراجعة المبدئية → التقييم النهائي →
 * موافقة المستوى الأول / الثاني / الثالث → investor "المقابل المالي" (payment) → "رسوم تمديد الرخصة" (payment) → مكتمل
 * (77930, 2026-11-23). After the third approval the payment task can take ~3 min to reach the To-Do list.
 *
 *   npm run test:public-project:extension
 *   $env:REQUEST_NUMBER="77800"; npm run test:public-project:extension   ← continue an existing request
 */
test(`${SERVICE} — submit and approve @e2e`, async ({ investor, employee }, testInfo) => {
  test.setTimeout(90 * 60_000);
  test.skip(!AUTHORISED_ENVS.includes(getEnvName()), `Submits a real request — authorised on ${AUTHORISED_ENVS.join(', ')} only.`);
  const extension = investor.publicProjectExtension;
  const existing = readVar('REQUEST_NUMBER') ?? RUN.request.trim();
  let requestNumber = existing ? getRequestNumber(existing) : '';
  let workflow: ApprovalWorkflow | undefined;

  const openNewRequest = async () => {
    await investor.requests.open();
    await investor.requests.startNewRequest(SERVICE);
    await extension.expectNewLoaded();
  };

  try {
    if (!requestNumber) {
      await test.step(`Investor: الخدمات → بدء الخدمة: ${SERVICE}`, async () => {
        await openNewRequest();
        await extension.wizard.expectActive(0);
      });

      await test.step('Step 1 — معلومات الرخصة: licence, new end date, declarations', async () => {
        const { licence, newEnd } = await extension.completeLicenceInformation(
          { licence: readVar('LICENCE_NUMBER') ?? RUN.licence.trim(), extendByMonths: RUN.extendByMonths },
          openNewRequest,
        );
        testInfo.annotations.push({ type: 'licence', description: `${licence} → ${newEnd}` });
      });

      await test.step('Steps 2–5, then الشروط والأحكام → إرسال', async () => {
        if (RUN.quarryDepthM.trim()) testInfo.annotations.push({ type: 'quarry depth', description: `${RUN.quarryDepthM.trim()} m` });
        const steps = await extension.passRemainingSteps(ATTACHMENT, { quarryDepthM: RUN.quarryDepthM.trim() || undefined });
        testInfo.annotations.push({ type: 'steps passed', description: steps.join(' → ') });
        requestNumber = await extension.acceptTermsAndSubmit();
        expect(requestNumber, 'Request number in the success dialog').toMatch(/^\d+$/);
      });
    }
    testInfo.annotations.push({ type: 'request', description: `${requestNumber}${existing ? ' (resumed)' : ' (new)'}` });
    workflow = new ApprovalWorkflow(investor, employee, requestNumber);

    await test.step(`Request ${requestNumber} is listed and submitted (not a draft)`, async () => {
      const status = await workflow!.requestStatus();
      testInfo.annotations.push({ type: 'status', description: status });
      expect(status, `Status of request ${requestNumber}`).not.toMatch(/مسودة/);
    });

    await test.step('Employee approvals ↔ investor tasks, until the request completes', async () => {
      const { handledTasks, finalStatus } = await workflow!.run();
      testInfo.annotations.push({ type: 'tasks handled', description: handledTasks.map((t) => `${t.side}: ${t.task} (${t.decision})`).join(' → ') || '(none)' });
      testInfo.annotations.push({ type: 'final status', description: finalStatus ?? '(none)' });
    });

    await test.step('Every payment verified, each with its own bill', async () => {
      const { bills } = workflow!.context;
      testInfo.annotations.push({ type: 'bills', description: bills.map((b) => `${b.task}: ${b.billId}`).join(' · ') || '(none)' });
      expect(new Set(bills.map((b) => b.billId)).size, 'Every payment used a different bill').toBe(bills.length);
      for (const bill of bills) expect(bill.verified, `Payment of bill ${bill.billId} was verified`).toBe(true);
    });
  } finally {
    if (workflow) await testInfo.attach('workflow-context.json', { body: JSON.stringify(workflow.context, null, 2), contentType: 'application/json' });
  }
});
