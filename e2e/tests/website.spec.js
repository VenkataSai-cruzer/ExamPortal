import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { WEBSITE_URL } from './urls.js';

// The Downloads page must render whatever version the static release
// manifest currently carries — read it from source instead of hardcoding
// a version here, so a release (which regenerates the manifest) does not
// break this test, but a page that stops showing the manifest does.
function manifestVersion(component) {
  const here = dirname(fileURLToPath(import.meta.url));
  const manifest = readFileSync(
    join(here, '..', '..', 'apps', 'website', 'src', 'lib', 'release-manifest.ts'),
    'utf8',
  );
  const match = manifest.match(
    new RegExp(`${component}:\\s*\\{[^}]*?version:\\s*'([^']+)'`),
  );
  if (!match) throw new Error(`No ${component} version found in release-manifest.ts`);
  return match[1];
}

test.describe('website', () => {
  test('landing page renders and navigates to Downloads', async ({ page }) => {
    await page.goto(`${WEBSITE_URL}/`);

    await expect(page).toHaveTitle(/Proctify/);
    await expect(
      page.getByRole('heading', {
        level: 1,
        name: 'Prepare exams anywhere. Run them offline in your lab.',
      }),
    ).toBeVisible();
    // The core product promise, stated on the landing page.
    await expect(
      page.getByRole('heading', { name: 'Students never write exams online.' }),
    ).toBeVisible();

    await page.getByRole('link', { name: 'Downloads', exact: true }).first().click();
    await expect(page).toHaveURL(`${WEBSITE_URL}/downloads`);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Lab downloads' }),
    ).toBeVisible();
  });

  test('Downloads page renders the current release version and installers', async ({ page }) => {
    const teacherVersion = manifestVersion('teacher');
    const studentVersion = manifestVersion('student');

    await page.goto(`${WEBSITE_URL}/downloads`);

    await expect(
      page.getByRole('heading', { level: 1, name: 'Lab downloads' }),
    ).toBeVisible();
    // Current published version of each component, from the manifest.
    await expect(
      page.getByText(`Teacher ${teacherVersion} · Student Kiosk ${studentVersion}`),
    ).toBeVisible();

    // Both lab shapes are offered: Windows pair and Linux (.deb) pair.
    await expect(page.getByRole('heading', { name: 'Windows Lab' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Linux Lab' })).toBeVisible();

    const teacherWindows = page.getByRole('link', {
      name: /Download Proctify Teacher for Windows Lab/,
    });
    await expect(teacherWindows).toBeVisible();
    await expect(teacherWindows).toHaveAttribute(
      'href',
      new RegExp(`${teacherVersion.replaceAll('.', '\\.')}.*\\.exe$`),
    );

    const studentLinux = page.getByRole('link', {
      name: /Download Student Kiosk for Linux Lab/,
    });
    await expect(studentLinux).toBeVisible();
    await expect(studentLinux).toHaveAttribute(
      'href',
      new RegExp(`${studentVersion.replaceAll('.', '\\.')}.*\\.deb$`),
    );
  });

  test('unknown route renders the not-found page', async ({ page }) => {
    await page.goto(`${WEBSITE_URL}/no-such-page-e2e`);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Page not found' }),
    ).toBeVisible();
  });
});
