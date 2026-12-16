import { Page } from '@playwright/test';
import { LoginPage, LoginSelectors } from '../LoginPage';

/**
 * Investor login screen — <ENV>_INVESTOR_URL (UAT: /MiningPortal/Login).
 *
 * Selectors VERIFIED on UAT (2026-10-19):
 *   username  <input id="Input_UsernameVal2">  (label "اسم المستخدم", email placeholder)
 *   password  <input id="Input_PasswordVal2" type="password">
 *   submit    the form's single <button type="submit"> ("تسجيل الدخول")
 *
 * These IDs are OutSystems widget names (no block prefix such as "b3-"), so they are
 * stable unless a developer renames the widget. Preferred long-term: data-testid attributes.
 */
export class InvestorLoginPage extends LoginPage {
  protected readonly selectors: LoginSelectors = {
    username: '#Input_UsernameVal2',
    password: '#Input_PasswordVal2',
    submit: 'button[type="submit"]',
  };

  constructor(page: Page) {
    super(page, 'investor');
  }

  /**
   * UAT (2026-12-14): /MiningPortal/Login opens on "تسجيل جديد" (Nafath registration: فرد/شركة + رقم الهوية); the
   * username/password form is behind "لديك حساب مسبق؟ تسجيل الدخول". Click it when that screen shows instead of the form.
   */
  protected override async revealForm(timeout: number): Promise<void> {
    const signInLink = this.page.locator('span', { hasText: /^\s*تسجيل الدخول\s*$/ }).filter({ visible: true }).first();
    // The error page ("RELOAD") ends the wait too, so LoginPage.open can retry instead of waiting the full timeout.
    await this.usernameInput.or(signInLink).or(this.reloadButton).first().waitFor({ timeout }).catch(() => undefined);
    if ((await this.usernameInput.count()) > 0 || !(await signInLink.isVisible().catch(() => false))) return;
    await signInLink.click();
    await this.usernameInput.waitFor({ timeout: 30_000 }).catch(() => undefined);
  }
}
