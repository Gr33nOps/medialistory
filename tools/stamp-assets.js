#!/usr/bin/env node
/**
 * Vercel build step: add a content hash to every local script, stylesheet
 * and icon link in the HTML pages, e.g. `common.js` → `common.js?v=3f9a1c2b`.
 *
 * vercel.json lets browsers keep any `?v=`-stamped JS/CSS for a year, so moving
 * between pages no longer downloads and re-parses ~400 KB of the same files.
 * When a file changes its hash changes, and the next page load fetches it.
 *
 * It edits the files in place in the build container only; the repository
 * copies stay unstamped, so local dev (`npm run dev:worker`) is unchanged.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// It rewrites the HTML in place, so never touch a working copy by accident.
if (!process.env.VERCEL && !process.argv.includes('--force')) {
  console.log('stamp-assets: skipped (runs in Vercel builds; pass --force to run here)');
  process.exit(0);
}

const ROOT = path.resolve(__dirname, '..', 'Frontend');
const hashes = new Map();

function hashOf(file) {
  if (!hashes.has(file)) {
    const full = path.join(ROOT, file);
    const value = fs.existsSync(full)
      ? crypto.createHash('sha1').update(fs.readFileSync(full)).digest('hex').slice(0, 10)
      : null;
    hashes.set(file, value);
  }
  return hashes.get(file);
}

// Only bare relative or root-relative paths without a query string.
const ATTR = /\b(src|href)="(\/?)([A-Za-z0-9_\-./]+\.(?:js|css|svg|png|ico|webmanifest))"/g;

let pages = 0;
let stamped = 0;
for (const name of fs.readdirSync(ROOT)) {
  if (!name.endsWith('.html')) continue;
  const full = path.join(ROOT, name);
  const before = fs.readFileSync(full, 'utf8');
  const after = before.replace(ATTR, (match, attr, slash, file) => {
    const hash = hashOf(file);
    if (!hash) return match;
    stamped++;
    return `${attr}="${slash}${file}?v=${hash}"`;
  });
  if (after !== before) {
    fs.writeFileSync(full, after);
    pages++;
  }
}

console.log(`stamp-assets: ${stamped} asset links in ${pages} pages`);
