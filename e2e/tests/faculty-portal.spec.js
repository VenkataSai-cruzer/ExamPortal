import { expect, test } from '@playwright/test';
import { FACULTY_URL } from './urls.js';

// Built with placeholder Supabase env (see playwright.config.js), so the
// login page renders in its production shape. We never click Continue
// with Google — real OAuth needs a real faculty account, which CI does
// not have and should not have.
test.describe('faculty portal', () => {
  test('login page renders with Google sign-in', async ({ page }) => {
    await page.goto(`${FACULTY_URL}/`);

    await expect(page).toHaveTitle(/Proctify Faculty Portal/);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Proctify Faculty Portal' }),
    ).toBeVisible({ timeout: 15_000 });

    const google = page.getByRole('button', { name: /Continue with Google/ });
    await expect(google).toBeVisible();
    await expect(google).toBeEnabled();

    // Faculty are told plainly: no separate Proctify password, and
    // students never write online.
    await expect(page.getByText(/no separate Proctify password/i)).toBeVisible();
    await expect(page.getByText(/Students never write online/)).toBeVisible();
  });

  test('production build offers no demo mode', async ({ page }) => {
    await page.goto(`${FACULTY_URL}/`);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Proctify Faculty Portal' }),
    ).toBeVisible({ timeout: 15_000 });
    // Demo mode is a development-only aid; it must never ship.
    await expect(page.getByRole('button', { name: /demo/i })).toHaveCount(0);
  });
});
