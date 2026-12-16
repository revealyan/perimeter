// Снимки приложения с Perimeter v2 под виртуальным дисплеем: запущенный Electron с --remote-debugging-port,
// через CDP открываем «Настройки → Серверы» (страница сервера v2 — настоящий статус по ssh), «Подключить сервер»
// (форма с выбором v2/бета) и рабочую область (пульт v2 в webview). Запуск: npx tsx apps/desktop/scripts/v2-shot.mts <порт cdp> <папка>
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Cdp } from '../../../packages/supervisor/src/panels/rbrowser.js';

const port = Number(process.argv[2] ?? 9333);
const out = process.argv[3] ?? join(process.env['HOME']!, '.cache/tmp/perimeter-stand/shots');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let wsUrl = '';
for (let i = 0; i < 40 && !wsUrl; i++) {
  try {
    const list = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as Array<{ type: string; url: string; webSocketDebuggerUrl: string }>;
    wsUrl = list.find((t) => t.type === 'page' && !t.url.startsWith('app://') && !t.webSocketDebuggerUrl.includes('app://'))?.webSocketDebuggerUrl ?? '';
  } catch { /* ещё не поднялся */ }
  if (!wsUrl) await sleep(500);
}
if (!wsUrl) throw new Error('Electron не открыл CDP');
const cdp = await Cdp.connect(wsUrl);
const shot = async (name: string) => {
  const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(out, name), Buffer.from(String(r['data']), 'base64'));
  console.log('shot', name);
};
const evalJs = async (js: string) => { const r = await cdp.send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true }); return (r['result'] as { value?: unknown })?.value; };

await cdp.send('Page.enable');
await cdp.send('Runtime.enable');
await sleep(4000);
// «Этот компьютер» не поднимаем: в стенде нужен только сервер v2
await evalJs(`localStorage.setItem('perimeter:local-enabled','off'); localStorage.setItem('perimeter:notify','off'); 'ok'`);
console.log('connections:', await evalJs(`JSON.stringify((window.perimeterIPC && (await window.perimeterIPC.connections())) ?? null, null, 0)`));
await evalJs(`window.dispatchEvent(new CustomEvent('perimeter:command', { detail: 'settings:servers' })); 'ok'`);
await sleep(6000);
await shot('v2-servers.png');
// спаривание: диалог с QR и кодом (настоящая ssh-команда pair на сервере), закрыть — отмена
console.log('pair click:', await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent && x.textContent.includes('Спарить телефон по QR')); if (b) b.click(); return b ? 'clicked' : 'no button'; })()`));
await sleep(6000);
await shot('v2-pair.png');
console.log('pair close:', await evalJs(`(() => { const b = [...document.querySelectorAll('.pairv2 button')].find((x) => x.textContent && x.textContent.trim() === 'Закрыть'); if (b) b.click(); return b ? 'closed' : 'no close'; })()`));
await sleep(1500);
await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent && x.textContent.includes('Подключить сервер')); if (b) b.click(); return b ? 'clicked' : 'no button'; })()`);
await sleep(1500);
await shot('v2-new-server.png');
await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent && x.textContent.trim() === 'К списку'); if (b) b.click(); return b ? 'back' : 'no back'; })()`);
await sleep(800);
await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 'ok'`);
await sleep(1000);
await evalJs(`window.dispatchEvent(new CustomEvent('perimeter:command', { detail: 'settings:servers' })); 'ok'`);
await sleep(300);
await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent && x.textContent.includes('Полигон')); if (b) b.click(); return b ? 'clicked' : 'no card'; })()`);
await sleep(500);
await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 'ok'`);
await sleep(12000);
await shot('v2-console.png');
console.log('webviews:', await evalJs(`document.querySelectorAll('webview').length`));
cdp.close();
