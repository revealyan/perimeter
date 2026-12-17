// Снимки пульта v2 «как на телефоне» с настоящего сервера (полигон): Chromium с метриками iPhone и UA iOS, вход по
// ключу устройства (спаривание по ссылке из ssh `perimeter-v2 pair`, подтверждение «y»), снимки главных экранов;
// после — устройство отзывается. Запуск: npx tsx apps/web/scripts/phone-shot.mts [origin] [ssh-пользователь@хост]
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Cdp, chromiumArgs, explainLaunchError, findChromium } from '../../../packages/supervisor/src/panels/rbrowser.js';

const ORIGIN = process.argv[2] ?? 'https://3ae5d1.185.119.17.62.sslip.io';
const SSH_TARGET = process.argv[3] ?? 'root@185.119.17.62';
const SHIM = '/home/perimeterv2/.perimeter-v2/bin/perimeter-v2';
const OUT = join(homedir(), '.cache/tmp/perimeter-stand/phone');
const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
type InPage = (...args: never[]) => unknown;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });

const ssh = (cmd: string): string => execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=yes', '-i', `${homedir()}/.ssh/id_ed25519`, SSH_TARGET, cmd], { encoding: 'utf8', timeout: 60_000 });

class Page {
  readonly errors: string[] = [];
  constructor(private readonly cdp: Cdp, readonly sessionId: string) {
    cdp.on((e) => {
      const p = e.params as { exceptionDetails?: { exception?: { description?: string }; text?: string }; type?: string; args?: Array<{ value?: unknown; description?: string }>; entry?: { level?: string; text?: string } } | undefined;
      if (e.method === 'Runtime.exceptionThrown' && e.sessionId === sessionId) this.errors.push(String(p?.exceptionDetails?.exception?.description ?? p?.exceptionDetails?.text ?? 'exception').slice(0, 200));
      if (e.method === 'Runtime.consoleAPICalled' && e.sessionId === sessionId && p?.type === 'error') this.errors.push(String((p.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ')).slice(0, 200));
      if (e.method === 'Log.entryAdded' && e.sessionId === sessionId && p?.entry?.level === 'error') this.errors.push(String(p.entry.text).slice(0, 200));
    });
  }
  async ev(fn: InPage, ...args: unknown[]): Promise<any> {
    const r = await this.cdp.send('Runtime.evaluate', { expression: `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(',')})`, awaitPromise: true, returnByValue: true }, this.sessionId);
    if (r.exceptionDetails) throw new Error(String((r.exceptionDetails as { exception?: { description?: string } }).exception?.description ?? 'ошибка в странице'));
    return (r.result as { value?: unknown })?.value;
  }
  async wait(fn: InPage, what: string, ms = 15000, ...args: unknown[]): Promise<void> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      let ok = false;
      try { ok = (await this.ev(fn, ...args)) === true; } catch { ok = false; }
      if (ok) return;
      await sleep(100);
    }
    throw new Error(`не дождался: ${what}`);
  }
  async shot(label: string): Promise<string> {
    const r = (await this.cdp.send('Page.captureScreenshot', { format: 'png' }, this.sessionId)) as { data: string };
    const file = join(OUT, `${label}.png`);
    writeFileSync(file, Buffer.from(r.data, 'base64'));
    console.log('снимок', file);
    return file;
  }
  async click(sel: string, text?: string, nth = 0): Promise<void> {
    const pt = await this.ev((s: string, t: string | null, i: number) => {
      const els = [...document.querySelectorAll(s)].filter((e) => t === null || (e.textContent ?? '').includes(t));
      const el = els[i] as HTMLElement | undefined;
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, sel, text ?? null, nth);
    if (!pt) throw new Error(`нет элемента ${sel}${text ? ` «${text}»` : ''}`);
    for (const type of ['mousePressed', 'mouseReleased']) await this.cdp.send('Input.dispatchMouseEvent', { type, x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, this.sessionId);
  }
  async go(url: string): Promise<void> {
    await this.cdp.send('Page.navigate', { url }, this.sessionId);
    await this.wait((u: string) => location.href.split('#')[0] === u.split('#')[0] && document.readyState === 'complete' && !!document.getElementById('root')?.childElementCount, `загрузка ${url}`, 20000, url);
    await this.ev(async () => { await document.fonts.ready; });
  }
}

async function launchBrowser(profile: string): Promise<{ wsUrl: string; kill: () => void }> {
  const exe = findChromium();
  if (!exe) throw new Error('не нашёл Chromium (PERIMETER_CHROMIUM — путь вручную)');
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const child: ChildProcess = spawn(exe, [...chromiumArgs(profile)], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  const kill = (): void => { if (child.pid === undefined) return; try { process.kill(-child.pid, 'SIGKILL'); } catch { /* уже вышел */ } };
  return new Promise((resolve, reject) => {
    let tail = '';
    const timer = setTimeout(() => { kill(); reject(new Error(`Chromium не ответил за 30 с: ${explainLaunchError(tail) ?? tail.slice(-300)}`)); }, 30_000);
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (d: string) => {
      tail = (tail + d).slice(-4000);
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(tail);
      if (m) { clearTimeout(timer); resolve({ wsUrl: m[1]!, kill }); }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Chromium вышел при запуске (${code})`)); });
  });
}

// ─── билет спаривания на сервере: pair --json с stdin из fifo, подтверждение — позже ───
ssh('rm -f /tmp/phone-shot.in /tmp/phone-shot.out; mkfifo /tmp/phone-shot.in; (setsid nohup sleep 900 > /tmp/phone-shot.in 2>/dev/null < /dev/null &); (setsid nohup ' + SHIM + ' pair --json "Телефон стенда" < /tmp/phone-shot.in > /tmp/phone-shot.out 2>&1 &)');
let url = '';
for (let i = 0; i < 40 && !url; i++) { url = /pair\.url=(\S+)/.exec(ssh('cat /tmp/phone-shot.out'))?.[1] ?? ''; if (!url) await sleep(500); }
if (!url) throw new Error('pair не дал ссылку');
console.log('ссылка спаривания получена');

const profile = mkdtempSync(join(tmpdir(), 'pm-phone-'));
const browser = await launchBrowser(profile);
try {
  const cdp = await Cdp.connect(browser.wsUrl);
  const { targetId } = (await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
  const { sessionId } = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Log.enable', {}, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } }, sessionId);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sessionId);
  await cdp.send('Emulation.setUserAgentOverride', { userAgent: PHONE_UA, acceptLanguage: 'ru-RU,ru;q=0.9', platform: 'iPhone' }, sessionId);
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
  const phone = new Page(cdp, sessionId);

  await phone.go(url);
  await phone.wait(() => document.querySelector('.paircard')?.getAttribute('data-phase') === 'name', 'страница спаривания');
  await phone.click('.paircard .btn', 'Получить код');
  await phone.wait(() => document.querySelector('.paircard')?.getAttribute('data-phase') === 'code', 'код на телефоне', 15000);
  await phone.shot('01-pair-code');
  ssh('echo y > /tmp/phone-shot.in');
  await phone.wait(() => document.querySelector('.paircard')?.getAttribute('data-phase') === 'done', 'подтверждено', 20000);
  await sleep(1800);
  await phone.wait(() => !!document.querySelector('.phone') && document.querySelector('.gate') === null, 'пульт открылся после спаривания', 20000);
  await sleep(1200);
  await phone.shot('02-sessions');
  // экраны телефона: новая сессия (карточка сервера, папка), лента, задачи, ещё, настройки
  const tap = async (label: string, text: string): Promise<void> => {
    try { await phone.click('.ptab, .phead button, .pni, .pnav button', text); await sleep(1200); await phone.shot(label); }
    catch (e) { console.log('пропуск', label, String(e instanceof Error ? e.message : e).slice(0, 80)); }
  };
  await tap('03-new', 'Новая');
  // что предлагает выбор модели/аккаунта на телефоне (модели и профили аккаунта сервера)
  console.log('выбор модели:', await phone.ev(() => [...document.querySelectorAll('select.live-model option')].map((o) => o.textContent ?? '').join(' | ')) || '(нет — у аккаунта сервера нет моделей)');
  await tap('04-tasks', 'Задачи');
  await tap('05-more', 'Ещё');
  await tap('06-settings', 'Настройки');
  await tap('07-access', 'Доступ');
  console.log('ошибки страницы:', phone.errors.length ? phone.errors.slice(0, 5).join(' | ') : 'нет');
  cdp.close();
} finally {
  browser.kill();
  rmSync(profile, { recursive: true, force: true });
  // отозвать устройство стенда (по id — имя у владельца такое же)
  // отозвать только устройство, которое завёл этот прогон: id приходит от самого pair (pair.device) — по имени или
  // «последнему» нельзя: у владельца телефон с тем же именем (15.12 так отозвали его устройство)
  try {
    const ours = /pair\.device=([0-9a-f]+)/.exec(ssh('cat /tmp/phone-shot.out 2>/dev/null'))?.[1];
    if (ours) console.log('отзыв устройства стенда', ours.slice(0, 12), ssh(`${SHIM} revoke ${ours}`).trim());
    else console.log('устройство стенда не заводилось — отзывать нечего');
  } catch (e) { console.log('отзыв не вышел:', String(e instanceof Error ? e.message : e).slice(0, 120)); }
  try { ssh('kill $(pgrep -f "^sleep 900$") 2>/dev/null; rm -f /tmp/phone-shot.in /tmp/phone-shot.out'); } catch { /* не важно */ }
}
