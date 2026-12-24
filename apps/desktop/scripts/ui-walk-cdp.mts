// Мини-инструмент прогулки по Electron-стенду (ui-walk.sh): node cdp.mts targets | eval <цель> <js> | click <цель> <x> <y> |
// wheel <цель> <x> <y> <dy> | key <цель> Escape|Enter | type <цель> <текст> | shot <цель> <png> | zoom <цель> <png> <x> <y> <w> <h>.
// Цель — main | app://perimeter (строка в адресе цели CDP); координаты — страницы (для webview минус шапка окна).
// Запуск из корня worktree: npx tsx …
import { writeFileSync } from 'node:fs';
import { Cdp } from '../../../packages/supervisor/src/panels/rbrowser.js';
const PORT = 9336;
type Target = { type: string; url: string; webSocketDebuggerUrl: string };
type EvalResult = { result?: { value?: unknown; description?: string }; exceptionDetails?: { text?: string } };
const list = async (): Promise<Target[]> => (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()) as Target[];
const pick = async (match: string): Promise<Target | undefined> => { const l = await list(); const pages = l.filter((t) => t.type === 'page' || t.type === 'webview'); return match === 'main' ? pages.find((t) => !t.url.startsWith('app://')) : pages.find((t) => t.url.includes(match)); };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const [cmd, ...rest] = process.argv.slice(2);
const a: string[] = rest.map((x) => x ?? '');
if (cmd === 'targets') { for (const t of await list()) console.log(t.type, '|', t.url.slice(0, 110), '|', t.webSocketDebuggerUrl); }
else {
  const t = await pick(a[0] ?? '');
  if (!t) { console.log('нет цели', a[0]); process.exit(1); }
  const c = await Cdp.connect(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');
  if (cmd === 'eval') { const r = (await c.send('Runtime.evaluate', { expression: a[1], awaitPromise: true, returnByValue: true })) as EvalResult; console.log(JSON.stringify(r.result?.value ?? r.result?.description ?? r.exceptionDetails?.text ?? r).slice(0, 4000)); }
  else if (cmd === 'click') { const x = Number(a[1]), y = Number(a[2]); await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }); await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }); console.log('clicked', x, y); }
  else if (cmd === 'wheel') { await c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Number(a[1]), y: Number(a[2]), deltaX: 0, deltaY: Number(a[3]) }); console.log('wheel'); }
  // перетаскивание мышью (полоса прокрутки, карточка): press на (x1,y1), несколько шагов до (x2,y2), release
  else if (cmd === 'drag') { const [x1, y1, x2, y2] = a.slice(1, 5).map((v) => Number(v ?? 0)) as [number, number, number, number]; await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1 }); await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', clickCount: 1 }); for (let i = 1; i <= 8; i++) { await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1 + ((x2 ?? x1) - x1) * i / 8, y: y1 + ((y2 ?? y1) - y1) * i / 8, button: 'left', buttons: 1 }); await sleep(30); } await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1 }); console.log('drag', x1, y1, '→', x2, y2); }
  else if (cmd === 'type') { for (const ch of a[1] ?? '') await c.send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, key: ch }); console.log('typed'); }
  else if (cmd === 'key') { const k = a[1] ?? 'Escape'; await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: k === 'Escape' ? 27 : k === 'Enter' ? 13 : 0 }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k }); console.log('key', k); }
  else if (cmd === 'shot') { await sleep(400); const r = (await c.send('Page.captureScreenshot', { format: 'png' })) as { data?: string }; writeFileSync(a[1] ?? 'shot.png', Buffer.from(String(r.data), 'base64')); console.log('shot', a[1]); }
  // фрагмент страницы крупно (x y w h — координаты страницы): zoom <цель> <png> <x> <y> <w> <h> [масштаб=2]
  else if (cmd === 'zoom') { await sleep(400); const [x, y, w, h, s] = a.slice(2, 7).map(Number); const r = (await c.send('Page.captureScreenshot', { format: 'png', clip: { x: x ?? 0, y: y ?? 0, width: w ?? 400, height: h ?? 300, scale: s ?? 2 } })) as { data?: string }; writeFileSync(a[1] ?? 'zoom.png', Buffer.from(String(r.data), 'base64')); console.log('zoom', a[1]); }
  c.close();
}
