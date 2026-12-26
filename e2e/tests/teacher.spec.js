import { expect, test } from '@playwright/test';
import { TEACHER_URL } from './urls.js';

// The Teacher admin frontend as built for the lab. There is no backend
// behind this preview server, so the tests cover rendering and the
// sign-in form itself, not a real login — submitting would need the lab
// backend and a real admin account.
test.describe('teacher admin', () => {
  test('home page offers faculty sign-in and reaches the login page', async ({ page }) => {
    await page.goto(`${TEACHER_URL}/`);

    await expect(
      page.getByRole('heading', { level: 1, name: /Computer-based/ }),
    ).toBeVisible();

    await page.getByRole('link', { name: /Sign in as Faculty/ }).click();
    await expect(page).toHaveURL(`${TEACHER_URL}/admin/login`);
    await expect(page).toHaveTitle(/Faculty Sign In · Proctify/);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Sign in' }),
    ).toBeVisible();
  });

  test('admin login form renders and accepts input', async ({ page }) => {
    await page.goto(`${TEACHER_URL}/admin/login`);

    await expect(
      page.getByRole('heading', { level: 1, name: 'Sign in' }),
    ).toBeVisible();
    await expect(page.getByText('Faculty access to Proctify')).toBeVisible();

    const username = page.getByLabel('Username');
    const password = page.getByLabel('Password', { exact: true });
    await expect(username).toBeVisible();
    await expect(password).toBeVisible();
    await expect(password).toHaveAttribute('type', 'password');

    await username.fill('e2e-faculty');
    await password.fill('e2e-password');
    await expect(username).toHaveValue('e2e-faculty');

    // Show/hide password toggle flips the field type.
    await page.getByRole('button', { name: 'Show password' }).click();
    await expect(password).toHaveAttribute('type', 'text');
    await page.getByRole('button', { name: 'Hide password' }).click();
    await expect(password).toHaveAttribute('type', 'password');

    await expect(
      page.getByRole('button', { name: 'Sign in', exact: true }),
    ).toBeEnabled();
  });
});
