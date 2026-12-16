import fs from 'fs';
import { Browser, BrowserContext, BrowserContextOptions, Page, TestInfo } from '@playwright/test';
import {
  assertProdRunAllowed,
  getCredentials,
  getPortalUrls,
  getUser,
  PortalKey,
  UserDefinition,
  UserKey,
} from '@config/index';
import { isAnyLoginPage } from '@pages/login-paths';
import { createLogger } from '@utils/logger';
import { AuthStateStore } from './AuthStateStore';
import { strategyForPortal } from './strategies';

const log = createLogger('session');

/** One authenticated (or anonymous) user, fully isolated in its own BrowserContext. */
export interface UserSession {
  readonly label: string;
  readonly user?: UserDefinition & { key: UserKey };
  readonly portal: PortalKey;
  readonly context: BrowserContext;
  readonly page: Page;
}

/**
 * Creates and tracks isolated sessions for a single test.
 *
 * KEY DESIGN DECISION — one BrowserContext per user:
 * On UAT both portals are the same OutSystems app on the same domain. Two logins in the
 * same context would share (and overwrite) the same session cookies, so "investor submits,
 * employee approves" would silently run as one user. Each context has its own cookie jar
 * and storage, so any number of users can be active in one test with zero conflicts.
 *
 * Contexts are created from the worker's browser, so they inherit all `use` options from
 * playwright.config.ts (locale, timeouts, tracing, failure screenshots). Video is the one
 * artifact Playwright only records for its own `context` fixture, so it is added here.
 */
export class SessionManager {
  private readonly sessions = new Map<string, UserSession>();
  private readonly store = new AuthStateStore();

  constructor(
    private readonly browser: Browser,
    private readonly testInfo: TestInfo,
  ) {}

  /**
   * Returns an authenticated session for a registered user (e.g. 'investor1').
   * Calling it twice in the same test returns the same session.
   */
  async as(userKey: UserKey): Promise<UserSession> {
    const existing = this.sessions.get(userKey);
    if (existing) return existing;

    assertProdRunAllowed();
    const user = getUser(userKey);

    // Only one worker logs a user in at a time; the others wait and then reuse the session it saved.
    const session =
      (await this.tryReuse(user)) ??
      (await this.store.withLoginLock(user.key, async () => (await this.tryReuse(user)) ?? this.freshLogin(user)));
    this.sessions.set(userKey, session);
    return session;
  }

  /** A clean, NOT logged-in session on a portal — for login-page tests. */
  async anonymous(portal: PortalKey, label = `anonymous-${portal}`): Promise<UserSession> {
    assertProdRunAllowed();
    const key = `${label}#${this.sessions.size}`;
    const context = await this.newContext(label);
    const session: UserSession = { label, portal, context, page: await context.newPage() };
    this.sessions.set(key, session);
    return session;
  }

  private async tryReuse(user: UserDefinition & { key: UserKey }): Promise<UserSession | undefined> {
    const meta = this.store.getFresh(user.key);
    if (!meta) return undefined;

    const context = await this.newContext(user.key, { storageState: this.store.statePath(user.key) });
    const page = await context.newPage();
    try {
      // The landing page seen right after login requires authentication: if the saved
      // session expired server-side, OutSystems redirects to a login screen.
      await page.goto(meta.landingUrl);
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
      if (!isAnyLoginPage(page.url())) {
        log.info(`Reused saved session for ${user.key}`);
        return { label: user.key, user, portal: user.portal, context, page };
      }
    } catch (e) {
      log.warn(`Saved session for ${user.key} could not be validated: ${(e as Error).message}`);
    }
    log.info(`Saved session for ${user.key} is no longer valid — logging in again`);
    this.store.invalidate(user.key);
    await context.close();
    return undefined;
  }

  private async freshLogin(user: UserDefinition & { key: UserKey }): Promise<UserSession> {
    const credentials = getCredentials(user.key); // throws a clear ConfigError if missing
    getPortalUrls(user.portal); // validates the portal URL before opening a browser
    const context = await this.newContext(user.key);
    const page = await context.newPage();
    log.info(`Logging in ${user.key} via ${user.portal} portal`);
    const landingUrl = await strategyForPortal(user.portal).login(page, credentials);
    this.store.save(user.key, await context.storageState(), { landingUrl });
    return { label: user.key, user, portal: user.portal, context, page };
  }

  private videoMode(): string {
    const v = this.testInfo.project.use.video as unknown;
    if (!v) return 'off';
    return typeof v === 'string' ? v : ((v as { mode?: string }).mode ?? 'off');
  }

  private async newContext(label: string, options: BrowserContextOptions = {}): Promise<BrowserContext> {
    const mode = this.videoMode();
    const recordVideo = mode !== 'off' ? { dir: this.testInfo.outputPath(`videos-${label}`) } : undefined;
    const context = await this.browser.newContext({ ...(recordVideo ? { recordVideo } : {}), ...options });
    // The "Muneer" accessibility widget (bottom-left floating button) sits over wizard buttons such as
    // "تقديم الطلب" and intercepts their clicks (REFACTOR, request 78751, 2026-12-16). Hide it on every page.
    await context.addInitScript(() => {
      const css =
        '.muneer-trigger-button-box, #muneer-trigger-button, [data-muneer-trigger] { display: none !important; pointer-events: none !important; }';
      // The portal re-renders the document (the employee portal dropped a one-off <style>, 2026-12-16), so re-apply on every change.
      const apply = () => {
        if (!document.documentElement) return;
        if (!document.getElementById('pw-hide-muneer')) {
          const style = document.createElement('style');
          style.id = 'pw-hide-muneer';
          style.textContent = css;
          (document.head ?? document.documentElement).appendChild(style);
        }
        document.querySelectorAll<HTMLElement>('.muneer-trigger-button-box, [data-muneer-trigger]').forEach((el) => {
          el.style.setProperty('display', 'none', 'important');
          el.style.setProperty('pointer-events', 'none', 'important');
        });
      };
      new MutationObserver(apply).observe(document, { childList: true, subtree: true });
      apply();
    });
    // The init script alone is not enough: on the employee task page (reached from "إدارة المهام") it did not take
    // effect and the widget still covered the part wizard's "Next" arrow (78751, 2026-12-16). Playwright checks a
    // locator handler before every action, so remove the widget whenever it is visible — on every page of the context.
    const removeWidget = (page: Page) =>
      page
        .addLocatorHandler(
          // .first(): the investor portal can hold several copies of the widget (same id).
          page.locator('#muneer-trigger-button').first(),
          async () => {
            await page.evaluate(() =>
              document.querySelectorAll('.muneer-trigger-button-box, [data-muneer-trigger]').forEach((el) => el.remove()),
            );
          },
          { noWaitAfter: true },
        )
        .catch(() => undefined);
    context.on('page', (page) => void removeWidget(page));
    return context;
  }

  /** Closes every context; on failure attaches a final screenshot + video per user. */
  async dispose(): Promise<void> {
    const failed = this.testInfo.status !== this.testInfo.expectedStatus;
    const keepVideo = failed ? this.videoMode() !== 'off' : this.videoMode() === 'on';

    for (const session of this.sessions.values()) {
      if (failed && !session.page.isClosed()) {
        const shot = await session.page.screenshot({ fullPage: true, timeout: 5_000 }).catch(() => undefined);
        if (shot) await this.testInfo.attach(`${session.label} — final screen`, { body: shot, contentType: 'image/png' });
      }
      const video = session.page.video();
      await session.context.close();
      if (video) {
        const videoPath = await video.path().catch(() => undefined);
        if (videoPath && keepVideo) {
          await this.testInfo.attach(`${session.label} — video`, { path: videoPath, contentType: 'video/webm' });
        } else if (videoPath) {
          fs.rmSync(videoPath, { force: true });
        }
      }
    }
    this.sessions.clear();
  }
}
