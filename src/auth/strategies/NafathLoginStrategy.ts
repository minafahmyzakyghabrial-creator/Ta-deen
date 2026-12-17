import { Page } from '@playwright/test';
import { Credentials } from '@config/index';
import { NafathLoginPage } from '@pages/individual/NafathLoginPage';
import { LoginStrategy } from './LoginStrategy';

/** Individual login through Nafath: the national ID is `credentials.username`; there is no password. */
export class NafathLoginStrategy implements LoginStrategy {
  readonly name = 'nafath' as const;

  login(page: Page, credentials: Credentials): Promise<string> {
    return new NafathLoginPage(page).login(credentials.username);
  }
}
