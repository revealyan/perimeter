// Снимки окна с «этим компьютером» на v2 (Э2-3) под виртуальным дисплеем: запущенный Electron с --remote-debugging-port
// (dev: vite :5173 + изолированный HOME), через CDP:
//   1. localStorage: local-enabled=on, local-product=v2 → перезагрузка — окно само запускает хост и хаб (main ничего не
//      запускает при старте): дождаться «запущен · ws://…» (dev-хост грузится через tsx — 10–20 с); порты слушают, hello → ack;
//   2. стендовый VPS (127.0.0.1:1, бета — недоступен) — чтобы был виден сайдбар: строка «Этот компьютер · v2»: Perimeter v2
//      + «открыть пульт →» → снимок;
//   3. «открыть пульт →» → пульт v2 в webview на локальном хабе (список «Сессий пока нет», композер) → снимок;
//   4. «Сервер» → настройки локальной среды (выбор «бета / v2», статус) → снимок;
//   5. переключить на «бету» → v2 «остановлен», порты 8791/8792 свободны, supervisor беты «запущен» → снимки настроек и сайдбара;
//   6. обратно на «v2» → пульт; stopV2Local → «остановлен» + «Запустить» → кнопка → снова «запущен» → снимки.
// Сессий не заводим (это аккаунт владельца) — списка и композера достаточно.
// Запуск (из корня репозитория): npx tsx apps/desktop/scripts/local-v2-shot.mts [порт cdp=9333] [папка] ; код выхода 1 — что-то не сошлось.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { Cdp } from '../../../packages/supervisor/src/panels/rbrowser.js';

const port = Number(process.argv[2] ?? 9333);
const out = process.argv[3] ?? join(process.env['HOME']!, '.cache/tmp/perimeter-stand/shots');
mkdirSync(out, { recursive: true });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

let failed = false;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failed = true;
  console.log(`${ok ? '  ok  ' : 'FAIL  '}${name}${detail ? ` — ${detail}` : ''}`);
};

/** Слушает ли кто-то порт на 127.0.0.1 (ss -ltnp). */
const portBusy = (p: number): boolean => {
  try { return execFileSync('ss', ['-ltnp'], { encoding: 'utf8' }).split('\n').some((l) => l.includes(`127.0.0.1:${p} `)); } catch { return false; }
};

type Target = { type: string; url: string; webSocketDebuggerUrl: string; id?: string; title?: string };
const targets = async (): Promise<Target[]> => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as Target[];
let wsUrl = '';
for (let i = 0; i < 40 && !wsUrl; i++) {
  try {
    wsUrl = (await targets()).find((t) => t.type === 'page' && !t.url.startsWith('app://'))?.webSocketDebuggerUrl ?? '';
  } catch { /* ещё не поднялся */ }
  if (!wsUrl) await sleep(500);
}
if (!wsUrl) throw new Error('Electron не открыл CDP');
const cdp = await Cdp.connect(wsUrl);
const shot = async (name: string): Promise<void> => {
  const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(out, name), Buffer.from(String(r['data']), 'base64'));
  console.log('shot', name);
};
const evalJs = async (js: string): Promise<unknown> => {
  const r = await cdp.send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true });
  if (r['exceptionDetails']) throw new Error(`оценка не удалась: ${JSON.stringify(r['exceptionDetails']).slice(0, 300)}`);
  return (r['result'] as { value?: unknown })?.value;
};
const str = async (js: string): Promise<string> => String(await evalJs(js) ?? '');
/** Кликнуть первую кнопку с текстом (trim) — true, если нашли. */
const clickText = (text: string): Promise<boolean> => str(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent && x.textContent.trim() === ${JSON.stringify(text)}); if (b) b.click(); return b ? 'ok' : ''; })()`).then((r) => r === 'ok');
/** Выбрать вариант в <select> (React слушает change). */
const pick = (selector: string, value: string): Promise<boolean> => str(`(() => { const s = document.querySelector(${JSON.stringify(selector)}); if (!s) return ''; s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); return 'ok'; })()`).then((r) => r === 'ok');
const v2Status = (): Promise<string> => str(`window.perimeterIPC.v2LocalStatus().then((v) => v.status)`);
const betaStatus = (): Promise<string> => str(`window.perimeterIPC.localSupervisor()`);
async function waitFor(label: string, pred: () => Promise<boolean>, ms: number, state: () => Promise<string> = async () => ''): Promise<void> {
  const t0 = Date.now();
  while (!(await pred())) {
    if (Date.now() - t0 > ms) throw new Error(`не дождались: ${label} (${await state()})`);
    await sleep(250);
  }
}
/** Текст пульта внутри webview (отдельная цель CDP): подключился ли к хабу — список сессий «Сессий пока нет». */
const webviewText = async (): Promise<string> => {
  const t = (await targets()).find((x) => x.type === 'webview');
  if (!t) return '';
  try {
    const w = await Cdp.connect(t.webSocketDebuggerUrl);
    try {
      const r = await w.send('Runtime.evaluate', { expression: 'document.body ? document.body.innerText : ""', returnByValue: true });
      return String((r['result'] as { value?: unknown })?.value ?? '');
    } finally { w.close(); }
  } catch { return ''; }
};
/** hello уровня 2 к локальному хабу → ack proto 2. */
const hello = (url: string): Promise<boolean> => new Promise((res) => {
  const ws = new WebSocket(url);
  const t = setTimeout(() => { ws.close(); res(false); }, 10_000);
  ws.once('open', () => ws.send(JSON.stringify({ v: 1, ts: Date.now(), id: 'shot-1', type: 'cmd:hello', proto: 2, lastSeq: {}, client: { name: 'local-v2-shot', version: '0' } })));
  ws.on('message', (d) => {
    const f = JSON.parse(String(d)) as { id?: string; ok?: boolean; data?: { proto?: number } };
    if (f.id !== 'shot-1') return;
      clearTimeout(t);
      res(f.ok === true && f.data?.proto === 2);
      ws.close();
  });
  ws.once('error', () => { clearTimeout(t); res(false); });
});

await cdp.send('Page.enable');
await cdp.send('Runtime.enable');
await sleep(3000);

// webview смонтирован при «запущен» (хаб слушает): dom-ready → список сессий получен — экран «Сессий пока нет»
const consoleUp = async (): Promise<boolean> => (await str(`!!document.querySelector('webview.v2-webview.is-ready')`)) === 'true' && (await webviewText()).includes('Сессий пока нет');
// 1. холодный старт окна: продукт «v2», локальная среда включена, в main ничего не запущено — окно само запускает хост и хаб;
//    активная среда — local-v2: видно «запускается…» (адрес уже есть, пульта ещё нет), затем «запущен» → пульт
console.log('\n1. окно: продукт «v2», локальная среда включена → окно само запускает v2');
await evalJs(`localStorage.setItem('perimeter:local-enabled','on'); localStorage.setItem('perimeter:local-product','v2'); localStorage.setItem('perimeter:notify','off'); localStorage.setItem('perimeter:env','local-v2'); 'ok'`);
await evalJs(`window.perimeterIPC.stopV2Local().then(() => 'ok')`);
await cdp.send('Page.reload');
await sleep(500);
try {
  await waitFor('«запускается…» в рабочей области', async () => (await str(`document.querySelector('.v2-local')?.textContent || ''`)).includes('запускается'), 20_000);
  const startingText = await str(`document.querySelector('.v2-work')?.textContent || ''`);
  check('«запускается…»: статус, адрес хаба, без webview и без «Запустить»', startingText.includes('запускается…') && startingText.includes('ws://127.0.0.1:') && (await str(`!!document.querySelector('webview')`)) !== 'true' && !startingText.includes('Запустить'), startingText.replace(/\s+/g, ' ').slice(0, 200));
  await shot('local-v2-starting.png');
} catch (e) { console.log(`   (кадр «запускается…» не поймали: ${(e as Error).message})`); }
await waitFor('«запущен · ws://…»', async () => (await v2Status()).startsWith('запущен · ws://'), 90_000, v2Status);
const st1 = await v2Status();
check('v2LocalStatus: «запущен · ws://…»', st1.startsWith('запущен · ws://'), st1);
await waitFor('пульт открыт и подключился', consoleUp, 60_000);
check('при «запущен» пульт открыт на локальном хабе', await consoleUp());
await sleep(1500);
await shot('local-v2-console.png');
const view = (await evalJs(`window.perimeterIPC.v2LocalStatus()`)) as { wsUrl: string; hostPort: number; hubPort: number };
check('порты хоста и хаба слушают', portBusy(view.hostPort) && portBusy(view.hubPort), `${view.hostPort}/${view.hubPort}`);
check('hello к локальному хабу → ack proto 2', await hello(view.wsUrl), view.wsUrl);
const ids1 = await str(`JSON.stringify(window.__connections.list.map((c) => c.id + ':' + (c.product || 'beta') + ':' + c.status))`);
console.log('   соединения:', ids1);
check('в списке local-v2 (запущен), записи беты local нет', ids1.includes('"local-v2:v2:запущен') && !ids1.includes('"local:'), ids1);

// перезагрузка при уже работающем v2 (адрес приходит сразу) и активная среда — VPS: сайдбар со строкой v2
await evalJs(`localStorage.setItem('perimeter:env','vps'); 'ok'`);
await cdp.send('Page.reload');
await sleep(1500);
await waitFor('«запущен» после перезагрузки окна (v2 уже работал)', async () => (await v2Status()).startsWith('запущен · ws://'), 15_000, v2Status);

// 2. стендовый VPS (бета, недоступен) → сайдбар со строкой v2
console.log('\n2. сайдбар: «Этот компьютер · v2» — Perimeter v2 · открыть пульт →');
// повторный запуск: стендовый VPS уже в списке (конфиг в изолированном HOME) — не дублируем
await evalJs(`window.perimeterIPC.connections().then((l) => { if (!l.some((c) => c.name === 'Полигон (стенд)')) return window.perimeterIPC.addConnection({ name: 'Полигон (стенд)', host: '127.0.0.1', port: 1, user: 'root', product: 'beta' }).then(() => 'added'); return 'exists'; })`);
const offlineRows = (): Promise<string> => str(`[...document.querySelectorAll('.env-offline')].map((e) => e.textContent).join(' | ')`);
await waitFor('сайдбар со строкой v2', async () => (await offlineRows()).includes('открыть пульт →'), 10_000, offlineRows);
await sleep(1500);
const row = await offlineRows();
check('строка «Этот компьютер: Perimeter v2» + «открыть пульт →»', row.includes('Этот компьютер: Perimeter v2') && row.includes('открыть пульт →'), row);
await shot('local-v2-sidebar.png');

// 3. «открыть пульт →» → пульт v2 на локальном хабе
console.log('\n3. рабочая область: пульт v2 в webview на локальном хабе');
await str(`(() => { const b = [...document.querySelectorAll('.env-offline button')].find((x) => x.textContent.includes('открыть пульт')); if (b) b.click(); return 'ok'; })()`);
await waitFor('webview готов и пульт подключился к хабу (список «Сессий пока нет»)', consoleUp, 60_000, async () => `${await str(`!!document.querySelector('webview.v2-webview.is-ready')`)} | ${await webviewText()}`);
const wtext = await webviewText();
check('пульт: «Сессий пока нет»', wtext.includes('Сессий пока нет'), wtext.replace(/\s+/g, ' ').slice(0, 160));
const src = await str(`document.querySelector('webview')?.getAttribute('src') || ''`);
check('адрес пульта: локальный хаб, server — имя записи', src === `app://perimeter/index.html?live=${encodeURIComponent(view.wsUrl)}&server=${encodeURIComponent('Этот компьютер · v2')}`, src);
check('раздел хранения persist:v2-local-v2', (await str(`document.querySelector('webview')?.getAttribute('partition') || ''`)) === 'persist:v2-local-v2');
check('шапка: статус V2Local', (await str(`document.querySelector('.v2bar-status')?.textContent || ''`)).includes('запущен · ws://'));
check('полосы «не запущен» нет', (await str(`!!document.querySelector('.v2-strip')`)) === 'false');
await sleep(2000);
await shot('local-v2-console.png');

// 4. «Сервер» → настройки локальной среды
console.log('\n4. настройки: «Этот компьютер: бета / v2», статус');
await str(`(() => { const b = [...document.querySelectorAll('.v2bar button')].find((x) => x.textContent.includes('Сервер')); if (b) b.click(); return 'ok'; })()`);
await waitFor('страница локальной v2', async () => (await str(`document.querySelector('.conn-product') ? document.querySelector('.conn-product').getAttribute('data-local-product') : ''`)) === 'v2', 10_000);
const settingsText = await str(`document.querySelector('.spage')?.textContent || ''`);
check('настройки открылись на «этом компьютере» (страница локальной v2, не форма нового сервера и не страница VPS)', settingsText.includes('Запускать Perimeter v2 на этом компьютере') && !settingsText.includes('Пароль нужен один раз') && !settingsText.includes('Параметры подключения'), settingsText.replace(/\s+/g, ' ').slice(0, 200));
check('выбор «бета / v2»: выбран v2; статус запущен', (await str(`document.querySelector('.conn-product [role="radio"][aria-checked="true"]')?.textContent`)) === 'Perimeter v2' && settingsText.includes('запущен · ws://'));
await sleep(800);
await shot('local-v2-settings.png');

// 5. «бета» → v2 остановлен, порты свободны, supervisor беты запущен
console.log('\n5. переключение на «бету»: v2 остановлен, supervisor беты запущен');
await str(`(() => { const b = document.querySelector('.conn-product [role="radio"]'); if (b && b.textContent === 'бета') b.click(); return 'ok'; })()`);
await waitFor('v2 «остановлен»', async () => (await v2Status()) === 'остановлен', 15_000, v2Status);
await waitFor('порты v2 свободны', async () => !portBusy(view.hostPort) && !portBusy(view.hubPort), 10_000);
check('v2LocalStatus: «остановлен»', (await v2Status()) === 'остановлен');
check(`порты ${view.hostPort}/${view.hubPort} свободны`, !portBusy(view.hostPort) && !portBusy(view.hubPort));
await waitFor('supervisor беты «запущен»', async () => (await betaStatus()) === 'запущен', 60_000, betaStatus);
check('localSupervisor: «запущен»', (await betaStatus()) === 'запущен');
await waitFor('клиент беты подключился (среда live)', async () => (await str(`window.__perimeterEnvs.get('local').status`)) === 'live', 30_000, async () => str(`window.__perimeterEnvs.get('local').status`));
check('в списке local (бета), local-v2 нет', (await str(`JSON.stringify(window.__connections.list.map((c) => c.id))`)).includes('"local"') && (await str(`JSON.stringify(window.__connections.list.map((c) => c.id))`)).includes('local-v2') === false);
const betaPage = await str(`document.querySelector('.spage')?.textContent || ''`);
check('настройки: страница беты с выбором «бета»', betaPage.includes('Запускать supervisor на этом компьютере') && (await str(`document.querySelector('.conn-product')?.getAttribute('data-local-product') || ''`)) === 'beta', betaPage.replace(/\s+/g, ' ').slice(0, 160));
await sleep(1500);
await shot('local-beta-settings.png');
await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 'ok'`);
await sleep(1500);
const side = await str(`document.querySelector('.sidebar')?.textContent || ''`);
check('сайдбар беты: строка v2 ушла, «Сессий нет»', !side.includes('Perimeter v2') && side.includes('Сессий нет'), side.replace(/\s+/g, ' ').slice(0, 200));
await shot('local-beta-sidebar.png');

// 6. обратно на «v2» → пульт; «остановлен» + «Запустить» → кнопка
console.log('\n6. обратно на «v2»: пульт; остановка → «Запустить»');
await evalJs(`window.dispatchEvent(new CustomEvent('perimeter:command', { detail: 'settings:servers' })); 'ok'`);
await sleep(800);
await pick('.spage-env', 'local');
await waitFor('страница беты', async () => (await str(`document.querySelector('.conn-product')?.getAttribute('data-local-product') || ''`)) === 'beta', 10_000);
await str(`(() => { const b = [...document.querySelectorAll('.conn-product [role="radio"]')].find((x) => x.textContent === 'Perimeter v2'); if (b) b.click(); return 'ok'; })()`);
await waitFor('снова «запущен · ws://…»', async () => (await v2Status()).startsWith('запущен · ws://'), 90_000, v2Status);
check('v2LocalStatus: снова «запущен»', (await v2Status()).startsWith('запущен · ws://'), await v2Status());
await waitFor('настройки перешли на local-v2', async () => (await str(`document.querySelector('.conn-product')?.getAttribute('data-local-product') || ''`)) === 'v2', 10_000);
check('настройки: выбранная запись сменилась на local-v2 (не форма нового сервера)', (await str(`document.querySelector('.spage')?.textContent || ''`)).includes('Запускать Perimeter v2 на этом компьютере'));
await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 'ok'`);
await sleep(1000);
await str(`(() => { const b = [...document.querySelectorAll('.env-offline button')].find((x) => x.textContent.includes('открыть пульт')); if (b) b.click(); return 'ok'; })()`);
await waitFor('пульт снова готов и подключился', consoleUp, 60_000);
await sleep(1000);
await evalJs(`window.perimeterIPC.stopV2Local().then((v) => v.status)`);
await waitFor('«остановлен» в шапке', async () => (await str(`document.querySelector('.v2bar-status')?.textContent || ''`)).includes('остановлен'), 10_000);
await sleep(1000);
const stopped = await str(`document.querySelector('.v2-work')?.textContent || ''`);
check('пульт: «остановлен», без webview, кнопка «Запустить»', stopped.includes('остановлен') && (await str(`!!document.querySelector('webview')`)) === 'false' && /Запустить/.test(stopped), stopped.replace(/\s+/g, ' ').slice(0, 160));
await shot('local-v2-stopped.png');
check('кнопка «Запустить» есть', await clickText('Запустить'));
await waitFor('«запущен» после «Запустить»', async () => (await v2Status()).startsWith('запущен · ws://'), 90_000, v2Status);
await waitFor('пульт открыт заново и подключился', consoleUp, 60_000);
check('после «Запустить» пульт снова на локальном хабе', await consoleUp());
await sleep(1500);
await shot('local-v2-restarted.png');

console.log(failed ? '\nесть не сошедшееся' : '\nвсё сошлось');
cdp.close();
process.exit(failed ? 1 : 0);
