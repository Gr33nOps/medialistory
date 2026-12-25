#!/usr/bin/env node
/**
 * Draws the icon, logo and share-card images from the shelf mark.
 * Run after changing the mark or its colours: node tools/make-brand-images.cjs
 * Needs the Playwright dev dependency, Chrome, and a connection (web fonts).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { chromium } = require('@playwright/test');

const ROOT = path.resolve(__dirname, '..');
const INK = '#1c1524';
const PAPER = '#f7eedf';
const SPINES = [
  { name: 'Movies', fill: '#5b9df9', x: 0, h: 88 },
  { name: 'Shows', fill: '#34cf9a', x: 25, h: 70 },
  { name: 'Anime', fill: '#f277b1', x: 50, h: 98 },
  { name: 'Games', fill: '#f9b92e', x: 75, h: 58 }
];

// The mark fills a 111 x 112 box: four spines, then the shelf under them.
function mark() {
  return SPINES.map((s) => `<rect x="${s.x + 7}" y="${100 - s.h}" width="22" height="${s.h}" fill="${s.fill}"/>`).join('') +
    `<rect x="0" y="100" width="111" height="12" fill="${PAPER}"/>`;
}

function icon(size, { scale, radius = 0 }) {
  const width = size * scale;
  const k = width / 111;
  const x = (size - width) / 2;
  const y = (size - 112 * k) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" style="display:block">` +
    `<rect width="${size}" height="${size}" rx="${size * radius}" fill="${INK}"/>` +
    `<g transform="translate(${x} ${y}) scale(${k})">${mark()}</g></svg>`;
}

function card(width, height) {
  const heights = [430, 372, 462, 330];
  const spines = SPINES.map((s, i) =>
    `<div class="spine s${i}" style="height:${heights[i]}px;background-color:${s.fill}"><span>${s.name}</span></div>`).join('');
  return `<style>
    body { width: ${width}px; height: ${height}px; background: #2a2035; color: ${PAPER}; overflow: hidden; }
    .copy { position: absolute; left: 72px; bottom: 132px; }
    h1 { margin: 0; font: 400 76px/1 "Dela Gothic One"; letter-spacing: -.01em; }
    p { margin: 24px 0 0; font: 500 33px/1.35 "Schibsted Grotesk"; }
    .row { position: absolute; right: 64px; bottom: 76px; display: flex; align-items: flex-end; gap: 5px; }
    .spine { position: relative; width: 98px; color: ${INK}; border-radius: 4px 4px 0 0; }
    .spine span { position: absolute; left: 0; width: 98px; top: 44px; font: 400 42px/98px "Dela Gothic One"; writing-mode: vertical-rl; }
    .s1::before { content: ''; position: absolute; inset: 14px 0 auto; height: 18px; border-block: 6px solid ${INK}; box-sizing: border-box; }
    .s2::after { content: ''; position: absolute; inset: auto 0 0; height: 34px; background: ${PAPER}; }
    .s3 { background-image: linear-gradient(rgba(28,21,36,.55) 30px, transparent 0); }
    .shelf { position: absolute; left: 0; right: 0; bottom: 0; height: 76px; background: linear-gradient(#55426a 62px, #3d2e4e 0); }
  </style><div class="copy"><h1>MediaListory</h1><p>Everything you watch and play,<br>on one shelf.</p></div>
  <div class="row">${spines}</div><div class="shelf"></div>`;
}

function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    head.writeUInt8(size, at);
    head.writeUInt8(size, at + 1);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...images.map((image) => image.png)]);
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage();
  const fonts = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Dela+Gothic+One&family=Schibsted+Grotesk:wght@500&display=block">';

  async function draw(html, width, height, options) {
    await page.setViewportSize({ width, height });
    await page.setContent(`<!doctype html>${html.includes('<h1>') ? fonts : ''}<style>body{margin:0}</style>${html}`, { waitUntil: 'networkidle' });
    const missing = await page.evaluate(async () => {
      await document.fonts.ready;
      return !!document.querySelector('h1') && ![...document.fonts].some((f) => f.family.includes('Dela') && f.status === 'loaded');
    });
    if (missing) throw new Error('The web fonts did not load');
    return page.screenshot({ omitBackground: true, ...options });
  }
  const save = (file, data) => { fs.writeFileSync(path.join(ROOT, file), data); console.log(file, data.length); };

  const favicon = fs.readFileSync(path.join(ROOT, 'Frontend/favicon.svg'), 'utf8');
  const sizes = [];
  for (const size of [16, 32, 48]) {
    sizes.push({ size, png: await draw(favicon.replace('<svg ', `<svg width="${size}" height="${size}" style="display:block" `), size, size) });
  }
  save('Frontend/favicon.ico', ico(sizes));
  // iOS and Android round the corners themselves.
  save('Frontend/apple-touch-icon.png', await draw(icon(180, { scale: 0.66 }), 180, 180));
  save('Frontend/img/icon-maskable-512.png', await draw(icon(512, { scale: 0.5 }), 512, 512));
  save('Frontend/img/icon-192.png', await draw(icon(192, { scale: 0.7, radius: 0.18 }), 192, 192));
  save('Frontend/img/icon-512.png', await draw(icon(512, { scale: 0.7, radius: 0.18 }), 512, 512));
  const logo = await draw(icon(1000, { scale: 0.7, radius: 0.18 }), 1000, 1000);
  save('Frontend/img/logo.png', logo);
  save('docs/assets/logo.png', logo);
  save('Frontend/img/og-card.jpg', await draw(card(1200, 630), 1200, 630, { type: 'jpeg', quality: 90 }));
  save('docs/assets/social-preview.png', await draw(card(1280, 640), 1280, 640));
  await browser.close();
})().catch((error) => { console.error(error); process.exit(1); });
