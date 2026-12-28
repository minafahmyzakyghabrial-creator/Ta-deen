import fs from 'fs';
import path from 'path';
import { expect, test } from '@fixtures/test';
import { EnvName, getEnvName, getRequestNumber, readVar, UserKey } from '@config/index';
import { explorationRenewalData } from '@data/exploration-renewal.data';
import { ApprovalWorkflow } from '@flows/approval-workflow.flow';
import { ExplorationRenewalFlow, RenewalSubmission } from '@flows/exploration-renewal.flow';
import { EmployeePortal } from '@pages/employee/EmployeePortal';
import { InvestorPortal } from '@pages/investor/InvestorPortal';
import { StepReport } from '@pages/investor/exploration-license/WizardStep';

/**
 * Run settings for this file.
 *
 *   env       → environment this file runs on; overrides TEST_ENV from .env / npm scripts.
 *               Only AUTHORISED_ENVS may run it (it creates, pays and completes real requests); 'prod' is refused.
 *   investor  → investor who owns the licence, submits and pays the renewal ('investor1', 'investor2', …).
 *   employee  → employee who completes the tasks and approvals ('employee1', …).
 *               Defaults for both: "investor" / "employee" in test-data/<env>/exploration-renewal.json.
 *               Credentials come from .env: <ENV>_<USER>_USERNAME / <ENV>_<USER>_PASSWORD.
 *   request   → '' : create a NEW renewal request.
 *               '<number>' : continue THAT renewal request from where it is (REQUEST_NUMBER overrides it per run):
 *                 - draft ("مسودة"): filled from where it is and submitted;
 *                 - "بإنتظار الدفع": the submission fee is paid (bill saved at submit, or RUN.bill / BILL_NUMBER);
 *                 - submitted and paid: straight to the employee tasks and approvals;
 *                 - "مكتمل": nothing left to do.
 *   bill      → SADAD bill of the submission fee, when it was not saved by this test's submit ('' = use the saved one).
 *   stopAt    → stop the workflow when this employee task opens (left untouched); undefined runs to "مكتمل".
 *   stopAfterPayment → true: stop once the submission fee (first payment) is paid and the request is "مرسل";
 *               no employee task is touched.
 *
 * The licence to renew and the renewal duration: test-data/<env>/exploration-renewal.json, or per run
 * RENEWAL_LICENSE_NUMBER / RENEWAL_DURATION_YEARS:
 *
 *   $env:REQUEST_NUMBER="78758"; npx playwright test tests/exploration-renewal --project=chromium --headed
 */
const RUN: { env: EnvName; request: string; bill: string; investor?: UserKey; employee?: UserKey; stopAt?: RegExp; stopAfterPayment?: boolean } = {
  env: 'refactor',
  request: '',
  bill: '',
  stopAfterPayment: true,
  // stopAt: /موافقة المستوى الاول/,
};

/** Environments where creating, paying and completing renewal requests is allowed. */
const AUTHORISED_ENVS: readonly EnvName[] = ['test', 'refactor', 'uat'];

if (RUN.env === 'prod') throw new Error('exploration-renewal.spec.ts must never run on PROD.');
process.env.TEST_ENV = RUN.env;
// Stopping at a task means the run must not give up while that task is still on its way.
if (RUN.stopAt) process.env.WORKFLOW_IDLE_MS ??= String(10 * 60_000);

/**
 * Renew Exploration License ("تجديد رخصة الكشف") — investor and employee sides, from a new request to "مكتمل":
 *
 *   1. "الخدمات" → search → "بدء الخدمة": "تجديد رخصة الكشف" → renewal wizard (LicenseTypeId 3 on REFACTOR, 23 on UAT)
 *   2. Step 1 "معلومات الطلب": declarations, the configured licence, renewal duration → Next (request number)
 *   3. Step 2 "موقع الطلب": the licence's coordinates, read-only
 *   4. Steps 3–8: work plan, financial capability, social and environmental studies, attachments, terms
 *   5. Step 9 "الدفع": application fee read, non-refundable-fee acknowledgement ticked → "إرسال"
 *      → success dialog: request number + SADAD bill; the request waits in "بإنتظار الدفع"
 *   6. The fee is paid through the payment notification utility; the request leaves "بإنتظار الدفع"
 *      ("سيتم تقديم طلب تجديد الرخصة الخاصة بك تلقائيًا بعد الدفع بنجاح")
 *   7. Employee tasks, investor To-Do payments and approvals (ApprovalWorkflow) until the request is "مكتمل"
 */
const resumed = readVar('REQUEST_NUMBER') ?? RUN.request.trim();

/** Statuses that mean the request was refused or dropped. */
const CLOSED_STATUS = /مرفوض|رفض|ملغ[يى]|إلغاء|الغاء|محذوف|مسحوب/;
const AWAITING_PAYMENT = /بإنتظار الدفع|بانتظار الدفع/;
/** Submission (request number + SADAD bill) saved at submit, so a later run can pay it. */
const submissionFile = (requestNumber: string) => path.resolve('.workflow-state', `${requestNumber}.submission.json`);

test(`Exploration License Renewal: ${resumed ? `continue request ${resumed}` : 'new request'} — submit, pay and approve @e2e @exploration-renewal`, async ({ sessions }, testInfo) => {
  test.setTimeout(120 * 60_000);
  test.skip(!AUTHORISED_ENVS.includes(getEnvName()), `Creates, pays and completes renewal requests — authorised on ${AUTHORISED_ENVS.join(', ')} only.`);
  const data = explorationRenewalData();
  const investorKey = RUN.investor ?? data.investor;
  const employeeKey = RUN.employee ?? data.employee;
  const investor = new InvestorPortal((await sessions.as(investorKey)).page);
  const flow = new ExplorationRenewalFlow(investor, data);
  const note = (type: string, description: string) => testInfo.annotations.push({ type, description });
  note('licence', data.licenseNumber);
  note('renewal duration', `${data.durationYears} yr`);
  note('users', `${investorKey} / ${employeeKey}`);

  let requestNumber = resumed ? getRequestNumber(resumed) : '';
  let submission: (RenewalSubmission & { amount: number }) | undefined;
  let workflow: ApprovalWorkflow | undefined;
  const reports: StepReport[] = [];
  try {
    // ---------------------------------------------------------------- wizard and submission
    let status = resumed ? (await test.step(`Request ${requestNumber}: current status`, () => flow.statusInList(requestNumber))).status : '';
    if (resumed) note('continued request', `${requestNumber} (${status})`);
    if (CLOSED_STATUS.test(status)) throw new Error(`Request ${requestNumber} is "${status}" — it cannot be continued. Set another request or '' for a new one.`);
    if (/مكتمل/.test(status)) {
      note('nothing to do', `Request ${requestNumber} is already "${status}"`);
      return;
    }

    if (!resumed || /مسودة/.test(status)) {
      await test.step(resumed ? `Investor: open renewal draft ${requestNumber}` : `Investor: الخدمات → بدء الخدمة: ${data.serviceType}`, async () => {
        if (!resumed) return flow.start();
        await flow.openDraft(requestNumber);
      });

      await test.step(`Step 1 — معلومات الطلب: licence ${data.licenseNumber}, ${data.durationYears} yr`, async () => {
        const { requestNumber: saved, report } = await flow.fillRequestInfo();
        reports.push(report);
        if (requestNumber) expect(saved, 'Request number of the continued draft').toBe(requestNumber);
        requestNumber = saved;
        note('request', requestNumber);
        report.notes.forEach((n) => note('step 1', n));
      });

      await test.step('Steps 2–9 — location (read-only) … terms and conditions, payment (fee + acknowledgement)', async () => {
        reports.push(...(await flow.completeToSubmit()));
        const fee = flow.fee;
        expect(fee, 'The payment step ("الدفع") was reached and read').toBeDefined();
        note('application fee', `${fee!.applicationFee} SAR — SADAD biller #${fee!.billerCode}, pay within ${fee!.payWithinDays} days`);
        // VERIFIED on REFACTOR 2026-12-16 (request 78758): 5000 SAR, biller #116, 7 days.
        expect.soft(fee!.applicationFee, 'Application fee shown on "الدفع"').toBeGreaterThan(0);
        expect.soft(fee!.billerCode, 'SADAD biller code shown on "الدفع"').toBe('116');
      });

      await test.step('Submit (إرسال) — request number and SADAD bill', async () => {
        const submitted = await flow.submit();
        note('submit response', submitted.message);
        expect(submitted.requestNumber, 'Request number in the success dialog').toBe(requestNumber);
        expect(submitted.sadadReference, 'SADAD reference of the application-fee bill').toMatch(/^\d{6,}$/);
        submission = { ...submitted, amount: flow.fee!.applicationFee };
        fs.mkdirSync(path.dirname(submissionFile(requestNumber)), { recursive: true });
        fs.writeFileSync(submissionFile(requestNumber), JSON.stringify(submission, null, 2));
        note('submission bill', `${submission.sadadReference} (${submission.amount})`);
        ({ status } = await flow.statusInList(requestNumber));
        note('status after submission', status);
        expect(status, 'Status after submission').not.toMatch(/مسودة/);
      });
    }

    // ---------------------------------------------------------------- submission fee
    const employee = new EmployeePortal((await sessions.as(employeeKey)).page);
    workflow = new ApprovalWorkflow(investor, employee, requestNumber);
    // The submission fee is the first payment: once anything was paid or handled, a later "بإنتظار الدفع" belongs to
    // a To-Do payment task that the workflow pays itself.
    const feeHandled = workflow.context.bills.some((b) => b.verified) || workflow.context.handledTasks.length > 0;
    status = await workflow.requestStatus();
    if (!feeHandled && AWAITING_PAYMENT.test(status)) {
      if (!submission) {
        const bill = readVar('BILL_NUMBER') ?? RUN.bill.trim();
        if (bill) submission = { requestNumber, sadadReference: bill, amount: 5_000, message: '' };
        else if (fs.existsSync(submissionFile(requestNumber))) submission = JSON.parse(fs.readFileSync(submissionFile(requestNumber), 'utf8'));
        else throw new Error(`Request ${requestNumber} is "${status}" but its SADAD bill is unknown — set RUN.bill or BILL_NUMBER.`);
      }
      await test.step(`Pay the application fee — bill ${submission!.sadadReference} (${submission!.amount})`, async () => {
        await workflow!.paySubmissionBill({ billId: submission!.sadadReference, amount: submission!.amount, description: 'رسوم تقديم الرخصة' });
        const now = await workflow!.requestStatus();
        note('status after payment', now);
        expect(now, `Status of request ${requestNumber} after the fee was paid`).not.toMatch(/مسودة|بإنتظار الدفع|بانتظار الدفع/);
      });
    } else note('status', status);

    if (RUN.stopAfterPayment) {
      await test.step(`Request ${requestNumber} is "مرسل" (submitted) — stop`, async () => {
        await expect
          .poll(async () => (status = await workflow!.requestStatus()), {
            message: `Status of request ${requestNumber} after the first payment`,
            timeout: 5 * 60_000,
            intervals: [5_000, 10_000, 15_000],
          })
          .toMatch(/مرسل/);
        note('stopped', `after the first payment — status "${status}"`);
      });
      return;
    }

    // ---------------------------------------------------------------- approvals
    const stepTitle = RUN.stopAt ? `Employee tasks and payments until the task matching ${RUN.stopAt}` : 'Employee tasks, payments and approvals until the request is completed';
    await test.step(stepTitle, async () => {
      const { stoppedAt, handledTasks } = await workflow!.run({ stopAt: RUN.stopAt });
      note('tasks handled', handledTasks.map((t) => `${t.side}: ${t.task} (${t.decision})`).join(' → '));
      if (RUN.stopAt) {
        expect(stoppedAt, `Workflow reached the employee task matching ${RUN.stopAt}`).toBeTruthy();
        note('stopped at', stoppedAt!);
      }
    });
    if (RUN.stopAt) return;

    await test.step('Payments distinct and verified, final status', async () => {
      const { bills, finalStatus } = workflow!.context;
      note('bills', bills.map((b) => `${b.task}: ${b.billId}`).join(' · ') || '(none)');
      expect(new Set(bills.map((b) => b.billId)).size, 'Every payment used a different bill').toBe(bills.length);
      for (const bill of bills) expect(bill.verified, `Payment of bill ${bill.billId} was verified`).toBe(true);
      note('final status', finalStatus ?? '');
      expect(finalStatus ?? '').toContain(readVar('EXPECTED_FINAL_STATUS') ?? 'مكتمل');
    });
  } finally {
    if (reports.length) await testInfo.attach('wizard-step-report.json', { body: JSON.stringify(reports, null, 2), contentType: 'application/json' });
    if (workflow) await testInfo.attach('workflow-context.json', { body: JSON.stringify(workflow.context, null, 2), contentType: 'application/json' });
  }
});
