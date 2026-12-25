// Guests can browse every category, results render, and search works.
const { test, expect } = require('@playwright/test');

const PAGES = [
  { path: '/movies.html', search: 'Search for movies…' },
  { path: '/series.html', search: 'Search for shows…' },
  { path: '/anime.html',  search: 'Search for anime…' },
  { path: '/home.html',   search: 'Search for games…' },
];

for (const p of PAGES) {
  test(`guest can browse ${p.path}`, async ({ page }) => {
    await page.goto(p.path);
    // results render for guests (no login required)
    await expect(page.locator('.game-card').first()).toBeVisible({ timeout: 20000 });
    expect(await page.locator('.game-card').count()).toBeGreaterThan(0);
    // search box has the category-specific placeholder
    await expect(page.locator('.search-input').first()).toHaveAttribute('placeholder', p.search);
  });
}

test('anime detail resolves for a guest', async ({ page }) => {
  await page.goto('/anime.html');
  const card = page.locator('.game-card').first();
  await card.waitFor({ state: 'visible', timeout: 20000 });
  const name = (await card.locator('.game-title-link').innerText()).trim();
  await card.click();
  // the title opens on its own page, headed by the name that was clicked
  await expect(page).toHaveURL(/\/title\.html\?ref=/);
  await expect(page.locator('#titleBody .game-detail-title')).toHaveText(name, { timeout: 20000 });
});

test('SEO essentials are served', async ({ request }) => {
  for (const path of ['/robots.txt', '/sitemap.xml', '/favicon.svg', '/favicon.ico', '/apple-touch-icon.png', '/site.webmanifest', '/img/icon-192.png', '/img/icon-512.png', '/img/icon-maskable-512.png', '/img/mask-icon.svg', '/img/og-card.jpg']) {
    const res = await request.get(path);
    expect(res.status(), path).toBe(200);
  }
});
