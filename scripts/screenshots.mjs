// Takes the README pictures: the scenes of src/main/showcase.ts, in a headless Chrome or Edge, on the page's sample data.
// Needs no network and shows nothing of this PC. Run: npm run screenshots [-- <folder>]   (default docs/images)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENES, sceneCode, SHOWCASE_QUERY, SHOWCASE_WARM_UP_MS } from '../src/main/showcase.ts';
import { findBrowser, sleep, startBrowser } from '../test/ui-browser.ts';

const out = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'images'));
fs.mkdirSync(out, { recursive: true });
const browser = findBrowser();
if (!browser) throw new Error('no Chrome or Edge found; set SAREEA_TEST_BROWSER');
const { page, close } = await startBrowser(browser);
try {
  await page.open(SHOWCASE_QUERY.replace('mock&', ''), { scale: 1.5 });
  await sleep(SHOWCASE_WARM_UP_MS);
  for (const s of SCENES) {
    await page.eval(sceneCode(s.script));
    await page.screenshot(path.join(out, `${s.name}.png`));
    console.log(`${s.name}.png`);
  }
} finally {
  await close();
}
