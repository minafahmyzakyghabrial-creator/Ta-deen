import { expect, Locator, Page } from '@playwright/test';
import { readNumber } from '@config/index';
import { BasePage } from '../BasePage';
import { LoginFailedError } from '../LoginPage';

/**
 * Individual (أفراد) login with Nafath — /MiningPortal/NafathLogin.
 *
 * VERIFIED on TEST (2026-11-26, individual1):
 *   - one field "الهوية الوطنية أو الإقامة" (#Input_UsernameVal, placeholder "أدخل الهوية الوطنية أو الإقامة") + "تحقق";
 *   - "تحقق" (ActionLoginRequest) shows the Nafath number to pick in the app and a "بانتظار الموافقة" button;
 *   - on TEST nothing has to be approved: the app polls (ActionCheck_Login_Status) and lands on /MiningPortal/HomePage
 *     after ~15 s, looking like an investor's portal (the individual's name in the profile menu).
 */
export class NafathLoginPage extends BasePage {
  constructor(page: Page) {
    super(page, 'individual');
  }

  get nationalIdInput(): Locator {
    return this.page.locator('#Input_UsernameVal');
  }

  get verifyButton(): Locator {
    return this.page.getByRole('button', { name: 'تحقق', exact: true });
  }

  async open(): Promise<void> {
    const timeout = readNumber('LOGIN_LOAD_TIMEOUT_MS', 120_000);
    for (let attempt = 1; attempt <= 2; attempt++) {
      await this.page.goto(this.urls.loginUrl);
      const rendered = await this.nationalIdInput.waitFor({ timeout }).then(() => true, () => false);
      if (rendered) break;
      if (attempt === 2) throw new LoginFailedError(this.portal, `the Nafath login form did not render in ${timeout / 1000} s.`);
    }
    await expect(this.verifyButton).toBeVisible();
  }

  /** National ID → "تحقق" → waits for the (simulated) Nafath approval. Resolves with the landing URL. */
  async login(nationalId: string): Promise<string> {
    await this.open();
    // The page loads Sentry after the form (as the other login screens); "تحقق" before that can be ignored.
    await this.page
      .waitForFunction(() => typeof (window as unknown as { Sentry?: { setUser?: unknown } }).Sentry?.setUser === 'function', undefined, { timeout: 20_000 })
      .catch(() => undefined);
    await this.nationalIdInput.fill(nationalId);
    await this.verifyButton.click();
    const loginPath = this.urls.loginPath.toLowerCase();
    const timeout = readNumber('NAFATH_APPROVAL_TIMEOUT_MS', 180_000);
    const outcome = await Promise.race([
      this.page
        .waitForURL((url) => url.pathname.toLowerCase() !== loginPath, { timeout })
        .then(() => 'success' as const)
        .catch(() => 'timeout' as const),
      this.feedback
        .of('error')
        .first()
        .waitFor({ state: 'visible', timeout })
        .then(() => 'error' as const)
        .catch(() => 'timeout' as const),
    ]);
    if (outcome === 'success') {
      await this.page.waitForLoadState('domcontentloaded');
      return this.page.url();
    }
    if (outcome === 'error') throw new LoginFailedError(this.portal, `the application showed an error: "${await this.feedback.textOf('error')}"`);
    throw new LoginFailedError(this.portal, `still on the Nafath login page ${timeout / 1000} s after "تحقق" — the approval never arrived.`);
  }
}
