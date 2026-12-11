// Renders brand/og/og-image.html to site/assets/og-deploynow.jpg (the og:image) and
// site/assets/og.png (same picture at the old URL), both 1200x630.
// Needs `npm ci` (for the geist fonts) and Playwright with Chromium.
import { chromium } from 'playwright';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
const here = path.dirname(fileURLToPath(import.meta.url));
const assets = path.join(here, '../../site/assets');
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(path.join(here, 'og-image.html')).href);
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: path.join(assets, 'og-deploynow.jpg'), type: 'jpeg', quality: 90 });
await page.screenshot({ path: path.join(assets, 'og.png'), type: 'png' });
await browser.close();
console.log('wrote og-deploynow.jpg and og.png in', assets);
