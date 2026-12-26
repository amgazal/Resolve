import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

async function reachFix(page: Page) {
  await page.goto('./');
  await page.getByRole('button', { name: /Requester/ }).click();
  await page.getByRole('combobox', { name: 'Device', exact: true }).selectOption('Laptop');
  await page.getByRole('combobox', { name: 'System', exact: true }).selectOption('macOS');
  await page.getByLabel('Describe the problem').fill('My MacBook joins Wi-Fi but websites do not load.');
  await page.getByRole('button', { name: 'Wi-Fi & Network' }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  for (const name of ['Yes', 'Yes', 'All of them', 'Nothing changed']) await page.getByRole('button', { name, exact: true }).click();
}
async function clean(page: Page) {
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa', 'wcag2aaa']).analyze()).violations).toEqual([]);
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), `overflow at ${width}`).toBe(true);
  }
}
test.beforeEach(async ({ page }) => {
  // Keep the run offline: the page works with its fallback fonts.
  await page.route('https://fonts.googleapis.com/**', (route) => route.fulfill({ contentType: 'text/css', headers: { 'access-control-allow-origin': '*' }, body: '' }));
  page.on('pageerror', (error) => { throw error; });
});

test('a device check reaches the technician only when included', async ({ page }) => {
  await reachFix(page);
  await page.getByRole('button', { name: 'Run the check' }).click();
  await expect(page.getByText(/^Working, about \d+ ms$/)).toBeVisible();
  await expect(page.getByText('This device can reach Resolve')).toBeVisible();
  await clean(page);
  await page.getByRole('button', { name: 'Skip ahead and send this to IT' }).click();
  await expect(page.getByLabel('Include this in the request')).toBeChecked();
  await page.getByLabel('Note for IT (optional)').fill('Started this morning.');
  await clean(page);
  await page.getByRole('button', { name: 'Send to IT', exact: true }).click();
  await expect(page.getByText(/RSV-\d+/).first()).toBeVisible();
});

test('a step with a wait offers a timer that finishes', async ({ page }) => {
  await page.clock.install();
  await reachFix(page);
  await page.getByRole('button', { name: 'Start a 5-second timer' }).click();
  await page.clock.runFor(6000);
  await expect(page.getByText("Time's up. Carry on with the step.")).toBeVisible();
});

test('the phone link opens only the steps', async ({ page, context }) => {
  await reachFix(page);
  await page.getByRole('button', { name: 'Show a code to scan' }).click();
  await expect(page.getByRole('img', { name: 'QR code that opens these steps' })).toBeVisible();
  const link = await page.getByRole('link', { name: 'Open the steps in a new tab' }).getAttribute('href');
  expect(link).toMatch(/#\/steps\/dns\/macOS$/);
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.goto(link!);
  await expect(phone.getByRole('heading', { level: 1 })).toContainText('DNS');
  await expect(phone.getByText('MacBook')).toHaveCount(0);
  await phone.getByLabel('I tried this').first().check();
  await clean(phone);
  await phone.goto('./#/steps/not-a-diagnosis');
  await phone.reload();
  await expect(phone.getByRole('heading', { name: 'Explore Resolve as' })).toBeVisible();
});

test('the desk spots a shared problem and updates everyone once', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button', { name: /IT Technician/ }).click();
  await expect(page.getByRole('heading', { name: /3 people reported the same thing/ })).toBeVisible();
  await page.getByRole('button', { name: 'Show these tickets' }).click();
  await expect(page.getByRole('button', { name: /^Open RSV/ })).toHaveCount(3);
  await page.getByRole('button', { name: 'Update everyone' }).click();
  await clean(page);
  await page.getByLabel(/Message to all 3 requesters/).fill('Network fault on the third floor. Back by 2 pm.');
  await page.getByRole('button', { name: 'Send to 3' }).click();
  await expect(page.getByText('Update sent to 3 people')).toBeVisible();
  await page.getByRole('button', { name: /^Open RSV.*Samir/ }).click();
  await expect(page.getByRole('dialog').getByText('Network fault on the third floor. Back by 2 pm.')).toHaveCount(1);
});
