// The sign-in page must always show the social sign-in buttons (regression
// for the rate-limited public-config bug) and stay visually neutral.
const { test, expect } = require('@playwright/test');

test('public-config returns the enabled providers (not rate-limited)', async ({ page, request }) => {
  // The API is on another origin in production, so ask the page where it is.
  await page.goto('/auth.html');
  const url = await page.evaluate(() => new URL(window.API_BASE + '/auth/public-config', location.href).href);
  // Hammer it: safe reads must be exempt from the auth rate limiter.
  for (let i = 0; i < 6; i++) {
    const res = await request.get(url);
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.providers)).toBe(true);
    expect(body.providers).toContain('google');
    expect(body.providers).toContain('github');
  }
});

test('sign-in page shows Google and GitHub buttons', async ({ page }) => {
  await page.goto('/auth.html');
  await expect(page.locator('#oauthGoogleBtn')).toBeVisible();
  await expect(page.locator('#oauthGithubBtn')).toBeVisible();
  await expect(page.locator('#oauthSection')).toBeVisible();
});

test('sign-in page is neutral (no category accent)', async ({ page }) => {
  await page.goto('/auth.html');
  // the neutral accent is paper (#f7eedf)
  await expect(page.locator('#loginForm .btn-primary')).toHaveCSS('background-color', 'rgb(247, 238, 223)');
});
