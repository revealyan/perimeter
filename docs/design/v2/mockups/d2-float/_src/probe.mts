// Проба макета по CDP: выполнить выражение в странице и напечатать JSON. Запуск из корня основного дерева:
//   npx tsx docs/design/v2/mockups/d2-float/_src/probe.mts <url> '<js-выражение>' [w] [h]
import { Cdp, chromiumLauncher, findChromium } from '/home/perimeter/projects/perimeter/packages/supervisor/src/panels/rbrowser.js';

import { readFileSync } from 'node:fs';
const [url, expr0, w = '1440', h = '900'] = process.argv.slice(2);
const expr = expr0.startsWith('@') ? readFileSync(expr0.slice(1), 'utf8') : expr0;
const browser = await chromiumLauncher(findChromium(), { display: 'headless' })();
try {
  const cdp = await Cdp.connect(browser.wsUrl);
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' }) as { targetId: string };
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }) as { sessionId: string };
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: Number(w), height: Number(h), deviceScaleFactor: 1, mobile: Number(w) < 600 }, sessionId);
  await cdp.send('Page.navigate', { url }, sessionId);
  await new Promise((r) => setTimeout(r, 1200));
  const res = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sessionId) as { result: { value: unknown; description?: string }, exceptionDetails?: { text: string; exception?: { description: string } } };
  if (res.exceptionDetails) console.error('ОШИБКА:', res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
  else console.log(typeof res.result.value === 'string' ? res.result.value : JSON.stringify(res.result.value, null, 1));
  cdp.close();
} finally {
  browser.kill();
  await Promise.race([browser.exited, new Promise((r) => setTimeout(r, 5000))]);
}
process.exit(0);
