// Per-category theming: each of the four category pages recolors the whole
// page (nav tab, masthead band, page accent), and the header is correct.
const { test, expect } = require('@playwright/test');

// The active nav tab is filled with the page's category colour, printed in ink.
const INK = 'rgb(28, 21, 36)';
const CATEGORY = [
  { path: '/movies.html', page: 'movies', title: 'Movies', fill: 'rgb(91, 157, 249)' },
  { path: '/series.html', page: 'series', title: 'Shows',  fill: 'rgb(52, 207, 154)' },
  { path: '/anime.html',  page: 'anime',  title: 'Anime',  fill: 'rgb(242, 119, 177)' },
  { path: '/home.html',   page: 'games',  title: 'Games',  fill: 'rgb(249, 185, 46)' },
];

for (const c of CATEGORY) {
  test(`${c.title} page is themed (${c.page})`, async ({ page }) => {
    await page.goto(c.path);
    // body carries the category so CSS accents recolor
    await expect(page.locator('body')).toHaveAttribute('data-page', c.page);
    // single, correct page-identity header
    const h1 = page.locator('.page-header-title');
    await expect(h1).toHaveText(c.title);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(h1).toHaveCSS('color', INK);
    const active = page.locator('.nav-tab.active');
    await expect(active).toHaveCSS('background-color', c.fill);
    await expect(active).toHaveCSS('color', INK);
    // the four category tabs each carry a data-cat
    await expect(page.locator('.nav-tab[data-cat]')).toHaveCount(4);
  });
}

test('non-category pages stay neutral (no category color)', async ({ page }) => {
  await page.goto('/about.html');
  await expect(page.locator('.nav-tab.active')).toHaveCount(0);
  // the neutral accent is paper (#f7eedf)
  await expect(page.locator('.about-cta .btn-primary')).toHaveCSS('background-color', 'rgb(247, 238, 223)');
});

test('page header is left-aligned and the logo keeps its four colours', async ({ page }) => {
  await page.goto('/anime.html');
  await expect(page.locator('.page-header')).toHaveCSS('text-align', 'left');
  const bars = await page.locator('.nav-brand .brand-mark i').evaluateAll((els) => els.map((el) => getComputedStyle(el).backgroundColor));
  expect(bars).toEqual(CATEGORY.map((c) => c.fill));
});
