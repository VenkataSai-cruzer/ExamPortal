// Teacher portal smoke flow in a real browser: health, sign-in
// (wrong + right password), dashboard, Exams and Laboratory pages.
// The backend under test is the real server with a fresh database
// (see start-server.js); the admin account is seeded from its env.
const { test, expect } = require('@playwright/test');

const ADMIN = { username: 'admin', password: 'e2e-admin-password' };

async function signIn(page, password = ADMIN.password) {
  await page.goto('/admin/login');
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  await page.getByLabel('Username').fill(ADMIN.username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('health endpoint reports ok with a live database', async ({ request }) => {
  const res = await request.get('/api/health');
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  expect(body.service).toBe('proctify-teacher');
  expect(body.status).toBe('ok');
  expect(body.db).toBe('ok');
  expect(body.frontendBuild).toBeTruthy();
});

test('landing page loads and offers sign-in', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Proctify').first()).toBeVisible();
});

test('wrong password is rejected and stays on sign-in', async ({ page }) => {
  await signIn(page, 'not-the-password');
  await expect(page).toHaveURL(/\/admin\/login/);
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  // An error message must be shown, not a silent failure.
  await expect(page.locator('body')).toContainText(/invalid|incorrect|failed|wrong/i);
});

test('teacher signs in, sees dashboard, Exams and Laboratory', async ({ page }) => {
  await signIn(page);
  await expect(page).toHaveURL(/\/admin\/dashboard/);
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Exams' }).first().click();
  await expect(page).toHaveURL(/\/admin\/exams/);
  await expect(page.getByRole('heading', { name: 'Exams', exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Laboratory' }).first().click();
  await expect(page).toHaveURL(/\/admin\/kiosks/);
  await expect(page.getByRole('heading', { name: 'Laboratory', exact: true })).toBeVisible();
});

test('protected admin pages redirect to sign-in when logged out', async ({ page }) => {
  await page.goto('/admin/dashboard');
  await expect(page).toHaveURL(/\/admin\/login/);
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
});
