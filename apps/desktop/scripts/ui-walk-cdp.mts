// Мини-инструмент: node cdp.mjs targets | eval <match> <js> | click <match> <x> <y> | shot <match> <file> | type <match> <text>
import { writeFileSync } from 'node:fs';
import { Cdp } from '/home/perimeter/projects/perimeter/packages/supervisor/src/panels/rbrowser.js';
const PORT = 9336;
const list = async () => (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json());
const pick = async (match) => { const l = await list(); const pages = l.filter((t) => t.type === 'page' || t.type === 'webview'); return match === 'main' ? pages.find((t) => !t.url.startsWith('app://')) : pages.find((t) => t.url.includes(match)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const [cmd, ...a] = process.argv.slice(2);
if (cmd === 'targets') { for (const t of await list()) console.log(t.type, '|', t.url.slice(0, 110), '|', t.webSocketDebuggerUrl); }
else {
  const t = await pick(a[0]); if (!t) { console.log('нет цели', a[0]); process.exit(1); }
  const c = await Cdp.connect(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');
  if (cmd === 'eval') { const r = await c.send('Runtime.evaluate', { expression: a[1], awaitPromise: true, returnByValue: true }); console.log(JSON.stringify(r.result?.value ?? r.result?.description ?? r.exceptionDetails?.text ?? r).slice(0, 4000)); }
  else if (cmd === 'click') { const x = Number(a[1]), y = Number(a[2]); await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }); await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }); console.log('clicked', x, y); }
  else if (cmd === 'wheel') { await c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Number(a[1]), y: Number(a[2]), deltaX: 0, deltaY: Number(a[3]) }); console.log('wheel'); }
  else if (cmd === 'type') { for (const ch of a[1]) await c.send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, key: ch }); console.log('typed'); }
  else if (cmd === 'key') { const k = a[1]; await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: k === 'Escape' ? 27 : k === 'Enter' ? 13 : 0 }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k }); console.log('key', k); }
  else if (cmd === 'shot') { await sleep(400); const r = await c.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(a[1], Buffer.from(String(r.data), 'base64')); console.log('shot', a[1]); }
  c.ws?.close?.();
}
