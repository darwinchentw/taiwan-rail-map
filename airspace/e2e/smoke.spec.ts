import { expect, test } from '@playwright/test';

test('train map loads with the airspace layer', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'warning' && m.text().includes('Airspace layer unavailable')) errors.push(m.text());
    if (m.type() === 'warning' && m.text().includes('3D aircraft disabled')) errors.push(m.text());
  });

  await page.goto('/?engine=maplibre');
  await expect(page.locator('#msg')).toBeHidden({ timeout: 60_000 });

  // The airspace module adds its search button and footer note once loaded.
  await expect(page.locator('#asearch-btn')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#asrc')).toContainText('航班', { timeout: 30_000 });

  // Aviation tab: count of aircraft in the air.
  await page.locator('.tabs button[data-sys="air"]').click({ timeout: 20_000 });
  await expect(page.locator('#cnt')).toHaveText(/空中 [1-9]\d* 架/, { timeout: 30_000 });

  // Search an airport → departures/arrivals board in the card.
  await page.locator('#asearch-btn').click();
  const input = page.locator('.air-search input');
  await input.fill('KYD');
  await expect(page.locator('.air-search li[data-i]').first()).toContainText('蘭嶼', { timeout: 15_000 });
  await input.press('Enter');
  const card = page.locator('#card');
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card.locator('h2')).toContainText('蘭嶼');
  await expect(card.locator('.air-tabs')).toBeVisible({ timeout: 20_000 });
  await expect(card.locator('.air-fids, .empty')).toBeVisible({ timeout: 20_000 });

  // Search a flight → aircraft card with live telemetry.
  await page.keyboard.press('Escape');
  await page.locator('#asearch-btn').click();
  await input.fill('1'); // digits only match flight numbers / callsigns, never airport codes
  const firstFlight = page.locator('.air-search li[data-i]').first();
  await expect(firstFlight).toBeVisible({ timeout: 15_000 });
  await expect(firstFlight).not.toContainText('看板');
  await input.press('Enter');
  await expect(card.locator('#aveh')).toContainText('高度', { timeout: 20_000 });
  await expect(card.locator('#afm')).toBeVisible();

  // Back to all systems: trains and aircraft counted together.
  await page.locator('.tabs button[data-sys="all"]').click();
  await expect(page.locator('#cnt')).toContainText('航空', { timeout: 20_000 });

  await page.waitForTimeout(3000); // let the 3D layer render a few frames
  expect(errors, errors.join('\n')).toEqual([]);
});
