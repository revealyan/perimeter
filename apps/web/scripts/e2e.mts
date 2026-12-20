// Живое поведение пульта на стенде — без supervisor'а, на подставных данных: настоящий Chromium без окна
// прогоняет сценарии (реплика → ход подставного агента, новая сессия, переезд, карточки, выборы в композере,
// настройки, задачи, база знаний, поиск, телефон). Проверка — утверждениями, в контрольных точках — снимки,
// и их смотреть глазами. Любое исключение или console.error в странице роняет сценарий: 10.12 падение Rich
// в первой реплике дало пустой снимок вместо ошибки — теперь такое видно сразу.
//
//   npx tsx apps/web/scripts/e2e.mts                все сценарии
//   npx tsx apps/web/scripts/e2e.mts agent move     выбранные (имена: npx tsx apps/web/scripts/e2e.mts --list)
//
// Пульт должен быть поднят: npm run web → 127.0.0.1:5174 (другой адрес — E2E_URL). Снимки — в E2E_OUT
// (по умолчанию ~/.cache/tmp/perimeter-stand/e2e). Сценарий открывается с чистым localStorage.
// Упавший сценарий не останавливает остальные; код выхода 1, если что-то упало.
//
// Функции в сценариях выполняются в странице: у них нет внешних переменных, аргументы уходят как JSON.
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Cdp, chromiumLauncher, findChromium } from '../../../packages/supervisor/src/panels/rbrowser.js';

const BASE = process.env['E2E_URL'] ?? 'http://127.0.0.1:5174';
const OUT = process.env['E2E_OUT'] ?? join(homedir(), '.cache/tmp/perimeter-stand/e2e');
/** E2E_TRACE=1 — сколько ждал каждое ожидание. */
const TRACE = process.env['E2E_TRACE'] === '1';
/**
 * Функция, которую выполнит страница: тело сериализуется, аргументы уходят как JSON — поэтому параметры «любые»
 * (в страницу они приходят без типов), а возвращаемое значение выводится и доступно сценарию с типом.
 */
type InPage<R = unknown, A extends any[] = any[]> = (...args: A) => R;
type Eval = { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text?: string } };

export class Page {
  constructor(private readonly cdp: Cdp, private readonly sessionId: string, readonly name: string, private readonly size: [number, number]) {}

  /** Открыть адрес пульта; по умолчанию — с чистым localStorage (стирание встраивается до скриптов страницы). */
  async open(path = '/', o: { clean?: boolean } = {}): Promise<void> {
    const s = this.sessionId;
    await this.cdp.send('Emulation.setDeviceMetricsOverride', { width: this.size[0], height: this.size[1], deviceScaleFactor: 1, mobile: false }, s);
    await this.cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, s);
    const seed = o.clean === false ? null : ((await this.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: 'try { localStorage.clear(); } catch {}' }, s)) as { identifier: string }).identifier;
    try {
      await this.cdp.send('Page.navigate', { url: BASE + path }, s);
      await this.ready();
    } finally {
      if (seed) await this.cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: seed }, s);
    }
  }
  /** Перезагрузить и дождаться нового документа (метка старого исчезает — иначе проверка попадает в прежнюю страницу). */
  async reload(): Promise<void> {
    await this.ev(() => { (window as unknown as { __old?: number }).__old = 1; });
    await this.cdp.send('Page.reload', {}, this.sessionId);
    await this.wait(() => typeof (window as unknown as { __old?: number }).__old === 'undefined', 'новый документ после перезагрузки', 20000);
    await this.ready();
  }
  /** Приложение смонтировано (не белый лист) и шрифты загружены — можно снимать. */
  private async ready(): Promise<void> {
    await this.wait(() => { const r = document.getElementById('root'); return !!document.querySelector('.win') && !!r && r.childElementCount > 0; }, 'приложение смонтировалось', 30000);
    await this.ev(async () => { await document.fonts.ready; });
  }

  async ev<R>(fn: InPage<R>, ...args: unknown[]): Promise<R> {
    const r = (await this.cdp.send('Runtime.evaluate', { expression: `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(', ')})`, awaitPromise: true, returnByValue: true }, this.sessionId)) as Eval;
    if (r.exceptionDetails) throw new Error(`страница бросила: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value as R;
  }
  /** Ждать, пока функция в странице не вернёт true. */
  async wait(fn: InPage<unknown>, what: string, ms = 12000, ...args: unknown[]): Promise<void> {
    const started = Date.now();
    const end = started + ms;
    let last: unknown;
    for (;;) {
      try { last = await this.ev(fn, ...args); } catch (err) { last = (err as Error).message; }
      if (last === true) { if (TRACE) console.log(`      ${Date.now() - started} мс  ${what}`); return; }
      if (Date.now() > end) throw new Error(`не дождались: ${what} (последнее: ${JSON.stringify(last)})`);
      await new Promise((r) => setTimeout(r, 60));
    }
  }
  /** Проверка-утверждение: не сошлось — сценарий падает с пояснением. */
  that(cond: unknown, what: string): void { if (!cond) throw new Error(what); }
  count(sel: string): Promise<number> { return this.ev((s) => document.querySelectorAll(s).length, sel); }
  text(sel: string): Promise<string> { return this.ev((s) => document.querySelector(s)?.textContent ?? '', sel); }
  attr(sel: string, name: string): Promise<string | null> { return this.ev((s, n) => document.querySelector(s)?.getAttribute(n) ?? null, sel, name); }
  url(): Promise<string> { return this.ev(() => location.search); }
  async click(sel: string, i = 0): Promise<void> {
    await this.ev((s, k) => { const e = document.querySelectorAll(s)[k]; if (!e) throw new Error(`нет ${s} №${k}`); e.click(); }, sel, i);
  }
  /** Клик по первому элементу, в тексте которого есть `text`. */
  async clickText(sel: string, text: string): Promise<void> {
    await this.ev((s, t) => { const e = [...document.querySelectorAll(s)].find((x) => (x.textContent ?? '').includes(t)); if (!e) throw new Error(`нет «${t}» среди ${s}`); e.click(); }, sel, text);
  }
  /** Ввод в управляемое поле: нативный сеттер + событие input, как от клавиатуры. */
  async type(sel: string, text: string): Promise<void> {
    await this.ev((s, v) => {
      const el = document.querySelector(s);
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) throw new Error(`нет поля ${s}`);
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, sel, text);
    await new Promise((r) => setTimeout(r, 120));
  }
  async press(key: string, vk: number): Promise<void> {
    const base = { key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base }, this.sessionId);
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, this.sessionId);
  }
  /** Настоящий mousedown в точке страницы — так закрываются поповеры «клик мимо». */
  async mouseDown(x: number, y: number): Promise<void> {
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, this.sessionId);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, this.sessionId);
  }
  /** Снимок контрольной точки: <сценарий>-<метка>.png в E2E_OUT. */
  async shot(label: string): Promise<string> {
    const r = (await this.cdp.send('Page.captureScreenshot', { format: 'png' }, this.sessionId)) as { data: string };
    const file = join(OUT, `${this.name}-${label}.png`);
    writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  }
}

export interface Scenario {
  name: string;
  title: string;
  size?: [number, number];
  run: (p: Page) => Promise<void>;
}

const PERM_LAST = '.fcol .fchunk:last-child > .perm:last-child'; // лента — фрагментами (.fchunk), карточка — последний элемент последнего фрагмента
const ENV_BTN = '.cbar .pick[aria-haspopup="menu"]';
// в странице нет замыканий: всё нужное — аргументами
/** Последняя карточка шагов содержит `k` шагов. */
const lastSteps: InPage = (k) => { const s = document.querySelectorAll('.gcard.steps'); return s.length > 0 && s[s.length - 1]!.querySelectorAll('.step').length === k; };
const feedHas: InPage = (text) => (document.querySelector('.fcol')?.textContent ?? '').includes(text);
const hasText: InPage = (sel, text) => (document.querySelector(sel)?.textContent ?? '').includes(text);

/** Отправить реплику в открытой сессии и дождаться новой карточки разрешения (всего их станет `want`). */
/** Проверить новую карточку разрешения: команда та, счётчик «ждёт N с» идёт. */
async function checkAsk(p: Page, command: string): Promise<void> {
  const cmd = await p.text(`${PERM_LAST} .cmd`);
  p.that(cmd.includes(command), `команда не та: «${cmd}»`);
  p.that(/ждёт \d+ с/.test(await p.text(`${PERM_LAST} .when`)), 'счётчик «ждёт N с» не идёт');
}
async function ask(p: Page, text: string, want: number, command: string): Promise<void> {
  await p.type('textarea.ctext', text);
  await p.click('[aria-label="Отправить"]');
  await p.wait((w) => document.querySelectorAll('.perm').length === w, `новая карточка разрешения (всего ${want})`, 15000, want);
  await checkAsk(p, command);
}

const SCENARIOS: Scenario[] = [
  {
    name: 'agent',
    title: 'реплика → ход подставного агента → отказ, разрешение, «дальше не спрашивая»',
    async run(p) {
      await p.open('/');
      const base = await p.count('.perm');
      p.that(base === 1, `в открытой сессии должна быть одна карточка разрешения, а их ${base}`);
      await p.type('textarea.ctext', 'Пересобери клиент');
      await p.shot('1-ввод');
      await p.click('[aria-label="Отправить"]');
      await p.wait(() => document.querySelectorAll('.you').length === 2, 'реплика в ленте');
      await p.wait(() => document.querySelectorAll('.think').length === 2, 'размышление');
      await p.shot('2-размышление');
      await p.wait(lastSteps, 'карточка шагов: поиск', 12000, 1);
      await p.wait(lastSteps, 'карточка шагов: правка', 12000, 2);
      await p.wait(() => !!document.querySelector('.agent .caret'), 'агент печатает');
      await p.shot('3-агент-печатает');
      await p.wait(() => document.querySelectorAll('.perm').length === 2, 'карточка разрешения', 15000);
      await checkAsk(p, 'npm run build');
      await p.shot('4-разрешение');
      await p.clickText(`${PERM_LAST} .btn`, 'Отклонить');
      await p.wait(() => document.querySelectorAll('.perm').length === 1 && (document.querySelector('.fcol')?.textContent ?? '').includes('Хорошо, сборку не трогаю'), 'ответ на отказ');
      await ask(p, 'Прогони тесты', 2, 'npm test');
      await p.clickText(`${PERM_LAST} .btn`, 'Разрешить');
      await p.wait(feedHas, 'итог команды', 15000, '1260 тестов');
      p.that(await p.count('.perm') === 1, 'карточка разрешения не снялась');
      p.that(await p.ev(() => { const s = [...document.querySelectorAll('.gcard.steps')].pop(); return !!s && s.querySelectorAll('.step').length === 3 && (s.textContent ?? '').includes('Команда'); }), 'нет шага «Команда» в карточке шагов');
      await ask(p, 'Сними снимок стенда', 2, 'ui-shot');
      await p.clickText(`${PERM_LAST} .btn`, 'Дальше не спрашивать');
      await p.wait(feedHas, 'итог после «дальше не спрашивать»', 15000, 'Два снимка готовы');
      await p.shot('5-итог');
    },
  },
  {
    name: 'new-session',
    title: 'новая сессия: проект, среда, реплика — сессия заведена и живёт; реплика вдогонку не портит ленту',
    async run(p) {
      await p.open('/?view=new');
      p.that((await p.text('.empty h1')) === 'Новая сессия', 'нет пустого состояния');
      await p.clickText('.ppop .mi', 'Делой');
      p.that((await p.text('.empty .pick')).includes('Делой'), 'проект не выбрался');
      await p.click(ENV_BTN, 3);
      await p.clickText('[aria-label="Где заведётся сессия"] .mi', 'Здесь · ноутбук');
      p.that((await p.ev((s) => document.querySelectorAll(s)[3]?.textContent ?? '', ENV_BTN)).includes('здесь'), 'среда не выбралась');
      await p.shot('1-проект-и-среда');
      await p.type('textarea.ctext', 'Обнови карту программы');
      await p.click('[aria-label="Отправить"]');
      await p.wait(hasText, 'сессия завелась с названием из реплики', 12000, '.mhead .ttl', 'Обнови карту программы');
      p.that((await p.url()).includes('view=session&id=s-'), 'адрес не ведёт в новую сессию');
      // строка в списке — в группе «Делой», работает; лента — реплика и ответ
      const row = await p.ev(() => {
        const proj = [...document.querySelectorAll('.proj')].find((x) => (x.textContent ?? '').includes('Делой'));
        const row = proj?.nextElementSibling;
        return { on: row?.classList.contains('on') ?? false, evm: row?.querySelector('.evm')?.textContent ?? '', st: !!row?.querySelector('.st') };
      });
      p.that(row.on && row.st && row.evm === 'здесь', `строка списка не та: ${JSON.stringify(row)}`);
      await p.wait(() => !!document.querySelector('.you') && !!document.querySelector('.agent:not(:empty)'), 'ответ на первую реплику', 15000);
      await p.shot('2-новая-сессия');
      // вторая реплика — пока первый ответ ещё печатается: обе переписки остаются целы
      await ask(p, 'Пересобери клиент', 1, 'npm run build');
      await p.clickText(`${PERM_LAST} .btn`, 'Разрешить');
      await p.wait(feedHas, 'итог в новой сессии', 15000, 'Клиент пересобран');
      const kinds = await p.ev(() => [...document.querySelectorAll('.fchunk > *')].map((x) => x.className));
      // обе реплики, две карточки шагов и три ответа (первый ход, «нашёл», итог команды) — ничего не затёрто
      const count = (part: string): number => kinds.filter((k) => String(k).split(' ').includes(part)).length;
      p.that(count('you') === 2 && count('agent') === 3 && kinds.filter((k) => String(k).includes('steps')).length === 2, `реплики и ответы вдогонку: ${JSON.stringify(kinds)}`);
      await p.shot('3-с-разрешением');
    },
  },
  {
    name: 'move',
    title: 'переезд «продолжить здесь»: строка в ленте, старая копия, тост и отмена',
    async run(p) {
      await p.open('/?view=session&id=deploy-vps');
      p.that(await p.count('.hl') === 0 && await p.count('.perm') === 1, 'стартовое состояние сессии не то');
      // строки с этим именем: «ждёт» сверху (без метки среды), в проекте — с меткой среды
      const rows = async (): Promise<string[]> => p.ev(() => [...document.querySelectorAll('.srow')].filter((x) => (x.textContent ?? '').includes('Деплой на VPS')).map((x) => `${x.classList.contains('need') ? 'ждёт' : 'ряд'}:${x.querySelector('.evm')?.textContent ?? ''}`));
      p.that((await rows()).join() === 'ждёт:', `до переезда в списке одна ждущая строка: ${JSON.stringify(await rows())}`);
      await p.click(ENV_BTN, 3);
      await p.shot('1-меню-среды');
      await p.clickText('[aria-label="Среда сессии"] .mi', 'Продолжить здесь');
      await p.wait(() => document.querySelectorAll('.hl').length === 1 && !!document.querySelector('.toast'), 'строка «переехала» и тост');
      p.that((await p.text('.hl')).includes('Переехала из VPS · velohost'), 'текст строки «переехала» не тот');
      p.that(await p.count('.perm') === 0, 'карточка разрешения осталась после переезда');
      // здесь сессия работает и никого не ждёт — ушла из строки «ждёт» в свой проект; старая копия — там же, спокойная
      p.that((await rows()).join() === 'ряд:здесь,ряд:VPS', `после переезда: ${JSON.stringify(await rows())}`);
      p.that((await p.text('.mhead .st')).includes('работает'), 'шапка не показывает, что сессия здесь работает');
      await p.shot('2-после-переезда');
      await p.clickText('.toast .undo', 'Отменить');
      await p.wait(() => document.querySelectorAll('.hl').length === 0 && !document.querySelector('.toast'), 'отмена переезда');
      p.that((await rows()).join() === 'ждёт:', 'после отмены в списке одна ждущая строка');
      p.that(await p.count('.perm') === 1, 'после отмены карточка разрешения не вернулась в ленту');
      // ещё раз — и закрыть тост крестиком; переезд остаётся
      await p.click(ENV_BTN, 3);
      await p.clickText('[aria-label="Среда сессии"] .mi', 'Продолжить здесь');
      await p.wait(() => !!document.querySelector('.toast'), 'тост');
      await p.click('.toast [aria-label="Закрыть"]');
      await p.wait(() => !document.querySelector('.toast') && document.querySelectorAll('.hl').length === 1, 'тост закрыт, переезд остался');
    },
  },
  {
    name: 'cards',
    title: 'колонка карточек: палитра, убрать, свернуть, переставить, скрыть колонку',
    async run(p) {
      await p.open('/');
      const labels = async (): Promise<string[]> => p.ev(() => [...document.querySelectorAll('.colc .card')].map((c) => c.getAttribute('aria-label') ?? ''));
      p.that(JSON.stringify(await labels()) === JSON.stringify(['Изменения', 'Терминал', 'Приложение', 'Контекст']), 'стартовый набор карточек не тот');
      await p.click('.cadd');
      await p.wait(() => !!document.querySelector('.pal'), 'палитра «Добавить карточку»');
      await p.shot('1-палитра');
      await p.clickText('.pal .pi', 'Файлы');
      p.that((await labels()).at(-1) === 'Файлы', 'карточка «Файлы» не добавилась');
      await p.clickText('.pal .pi', 'Файлы');
      p.that(!(await labels()).includes('Файлы'), 'повторный клик по пункту не убрал карточку');
      await p.clickText('.pal .pi', 'Браузер');
      await p.shot('2-добавили-браузер');
      await p.click('.cadd');
      await p.click('[aria-label="Убрать карточку «Браузер»"]');
      p.that(!(await labels()).includes('Браузер'), 'крестик не убрал карточку');
      await p.click('.colc .card .c-h');
      await p.wait(() => document.querySelectorAll('.colc .card.collapsed').length === 1, 'карточка свернулась');
      await p.shot('3-свернули');
      await p.click('.colc .card.collapsed .c-h');
      await p.wait(() => document.querySelectorAll('.colc .card.collapsed').length === 0, 'карточка развернулась');
      // перестановка: перетащить первую карточку на третью
      await p.ev(() => {
        const cards = [...document.querySelectorAll('.colc .card')];
        const dt = new DataTransfer();
        cards[0]!.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        cards[2]!.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        cards[2]!.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
        cards[0]!.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
      });
      p.that(JSON.stringify(await labels()) === JSON.stringify(['Терминал', 'Приложение', 'Изменения', 'Контекст']), `после перестановки: ${JSON.stringify(await labels())}`);
      await p.click('[aria-label="Колонка карточек"]');
      await p.wait(() => !document.querySelector('.colc'), 'колонка скрылась');
      p.that(await p.attr('[aria-label="Колонка карточек"]', 'aria-pressed') === 'false', 'кнопка колонки не отразила выключение');
      await p.shot('4-без-колонки');
      await p.click('[aria-label="Колонка карточек"]');
      await p.wait(() => !!document.querySelector('.colc'), 'колонка вернулась');
    },
  },
  {
    name: 'picks',
    title: 'выборы в композере и шапке: модель, усилие, доступ, режим; поповер контекста и «клик мимо»',
    async run(p) {
      await p.open('/');
      const picks = async (): Promise<string[]> => p.ev(() => [...document.querySelectorAll('.cbar .pick')].map((x) => (x.textContent ?? '').trim()));
      p.that(JSON.stringify(await picks()) === JSON.stringify(['Sonnet', 'Среднее', 'Авто', 'VPS']), 'подписи по умолчанию не те');
      await p.click('.cbar .pick', 0);
      await p.shot('1-меню-модели');
      await p.clickText('[aria-label="Модель сессии"] .mi', 'Opus');
      p.that(JSON.stringify(await picks()) === JSON.stringify(['Opus', 'Среднее', 'Авто', 'VPS']), `после выбора модели: ${JSON.stringify(await picks())}`);
      await p.click('.cbar .pick', 1);
      await p.clickText('[aria-label="Усилие: сколько агент думает перед ответом"] .mi', 'Высокое');
      await p.click('.cbar .pick', 2);
      await p.clickText('[aria-label="Доступ: что агент делает без спроса"] .mi', 'Без спроса');
      p.that(JSON.stringify(await picks()) === JSON.stringify(['Opus', 'Высокое', 'Без спроса', 'VPS']), `после трёх выборов: ${JSON.stringify(await picks())}`);
      await p.click('.mhead .gbtn.lite');
      await p.clickText('[aria-label="Режим доступа"] .mi', 'План');
      p.that((await p.text('.mhead .gbtn.lite')).includes('План'), 'режим в шапке не сменился');
      p.that(JSON.stringify(await picks()) === JSON.stringify(['Opus', 'Высокое', 'Без спроса', 'VPS']), 'смена режима сбила выборы в композере');
      await p.shot('2-выбрано');
      await p.click('.ringbtn');
      await p.wait(() => !!document.querySelector('.ctxp'), 'поповер контекста');
      await p.shot('3-контекст');
      await p.press('Escape', 27);
      await p.wait(() => !document.querySelector('.ctxp'), 'Esc не закрыл поповер контекста');
      await p.click(ENV_BTN, 3);
      await p.wait(() => !!document.querySelector('[aria-label="Среда сессии"]'), 'меню среды');
      await p.mouseDown(700, 300);
      await p.wait(() => !document.querySelector('[aria-label="Среда сессии"]'), 'клик мимо не закрыл меню среды');
    },
  },
  {
    name: 'settings',
    title: 'настройки: тема, стекло, палитра, переключатель — применяются и переживают перезагрузку',
    async run(p) {
      await p.open('/?view=settings&section=appearance');
      const html = (): Promise<Record<string, string>> => p.ev(() => { const d = document.documentElement.dataset; return { theme: d.theme ?? '', palette: d.palette ?? '', glass: d.glass ?? '', wall: d.wall ?? '' }; });
      p.that(JSON.stringify(await html()) === JSON.stringify({ theme: 'dark', palette: 'beta', glass: 'on', wall: 'wall' }), `стартовые атрибуты: ${JSON.stringify(await html())}`);
      await p.clickText('[aria-label="Тема"] button', 'Светлая');
      await p.wait(() => document.documentElement.dataset.theme === 'light', 'светлая тема');
      await p.click('[aria-label="Стекло"]');
      await p.wait(() => document.documentElement.dataset.glass === 'off', 'стекло выключилось');
      await p.click('.swc[aria-label="Закат"]');
      await p.wait(() => document.documentElement.dataset.palette === 'sunset', 'палитра «Закат»');
      p.that(await p.ev(() => document.querySelector('.swc[aria-label="Ультрафиолет"]')?.hasAttribute('disabled') ?? false), 'в светлой теме недоступная палитра должна быть выключена');
      await p.shot('1-свет-закат-без-стекла');
      await p.clickText('.snav .sni', 'Общие');
      await p.wait(hasText, 'раздел «Общие»', 12000, '.page h1', 'Общие');
      await p.click('[aria-label="Запускать при входе"]');
      await p.wait(() => (localStorage.getItem('perimeter:settings') ?? '').includes('"launchAtLogin":true'), 'настройка сохранилась');
      await p.shot('2-общие');
      await p.reload();
      await p.wait(() => document.documentElement.dataset.glass === 'off', 'стекло после перезагрузки');
      p.that(JSON.stringify(await html()) === JSON.stringify({ theme: 'light', palette: 'sunset', glass: 'off', wall: 'wall' }), `после перезагрузки: ${JSON.stringify(await html())}`);
      p.that(await p.attr('[aria-label="Запускать при входе"]', 'aria-checked') === 'true', 'переключатель не пережил перезагрузку');
      await p.clickText('.snav .sni', 'Внешний вид');
      p.that(await p.attr('[aria-label="Тема"] button:nth-child(1)', 'aria-checked') === 'true', 'сегмент темы не показал светлую');
      await p.clickText('[aria-label="Тема"] button', 'Тёмная');
      await p.wait(() => document.documentElement.dataset.theme === 'dark', 'тёмная тема');
      await p.wait(() => !document.querySelector('.swc[aria-label="Ультрафиолет"]')?.hasAttribute('disabled'), 'в тёмной теме все палитры доступны');
      await p.click('.swc[aria-label="Ультрафиолет"]');
      await p.wait(() => document.documentElement.dataset.palette === 'violet', 'палитра «Ультрафиолет»');
      await p.click('[aria-label="Стекло"]');
      await p.wait(() => document.documentElement.dataset.glass === 'on', 'стекло включилось');
      await p.shot('3-тьма-ультрафиолет');
      // пилюля «Настройки» ведёт обратно в последнюю сессию
      await p.click('.spill');
      await p.wait(() => !!document.querySelector('.feed') && !document.querySelector('.spill.on'), 'пилюля «Настройки» вернула в сессию');
    },
  },
  {
    name: 'tasks',
    title: 'задачи: «Отправить агенту» из кнопки и из карточки — задача уходит агенту в «В работе»',
    async run(p) {
      await p.open('/?view=tasks');
      const cols = async (): Promise<number[]> => p.ev(() => [...document.querySelectorAll('.bcol')].map((c) => c.querySelectorAll('.bcard').length));
      p.that(JSON.stringify(await cols()) === '[3,3,2,2]', `стартовая доска: ${JSON.stringify(await cols())}`);
      await p.click('.h-act .btn.primary');
      await p.wait(() => !!document.querySelector('.modal'), 'диалог «Отправить агенту»');
      p.that((await p.text('.modal .gets')).includes('Проверить карточки приложений на стенде'), 'в диалоге не первая задача очереди');
      await p.click('.modal .sel');
      await p.clickText('.modal .pop .mi', 'Codex · рабочий');
      await p.shot('1-диалог');
      await p.clickText('.modal .mf .btn', 'Отправить');
      await p.wait(() => !document.querySelector('.modal') && !!document.querySelector('.toast'), 'диалог закрылся, тост');
      p.that(JSON.stringify(await cols()) === '[2,4,2,2]', `после отправки: ${JSON.stringify(await cols())}`);
      const moved = await p.ev(() => [...document.querySelectorAll('.bcard')].find((x) => (x.textContent ?? '').includes('Проверить карточки приложений на стенде'))?.textContent ?? '');
      p.that(moved.includes('Кантор') && moved.includes('вводная отправлена'), `карточка в «В работе» не та: «${moved}»`);
      // задача стала сессией: в списке она работает; ссылка в карточке ведёт в неё, в ленте — вводная и ход агента
      await p.wait(() => [...document.querySelectorAll('.srow')].some((x) => (x.textContent ?? '').includes('Проверить карточки приложений на стенде') && !!x.querySelector('.st')), 'сессия задачи в списке');
      await p.clickText('.bcard .lnk', 'Проверить карточки приложений на стенде');
      await p.wait(hasText, 'открылась сессия задачи', 12000, '.mhead .ttl', 'Проверить карточки приложений на стенде');
      p.that((await p.text('.you')).includes('Подними vite и api на стенде'), 'в ленте сессии задачи нет вводной');
      await p.wait(() => document.querySelectorAll('.perm').length === 1, 'агент сессии задачи просит команду', 15000);
      await p.shot('3-сессия-задачи');
      await p.clickText('.snav .sni', 'Задачи');
      await p.wait(() => !!document.querySelector('.kanban'), 'обратно на доску');
      await p.clickText('.bcard', 'Обновить карту программы');
      await p.wait(() => !!document.querySelector('.modal'), 'диалог из карточки');
      p.that((await p.text('.modal .gets')).includes('Обновить карту программы'), 'в диалоге не та задача');
      await p.clickText('.modal .mf .btn', 'Отправить');
      await p.wait(() => !document.querySelector('.modal'), 'диалог закрылся');
      await p.click('.h-act .btn.primary');
      await p.wait(() => !!document.querySelector('.modal'), 'диалог снова открыт');
      p.that((await p.text('.modal .gets')).includes('Сжать старые ленты'), 'после двух отправок диалог держит ушедшую задачу');
      await p.clickText('.modal .mf .btn', 'Отмена');
      await p.wait(() => !document.querySelector('.modal'), 'диалог закрыт по «Отмена»');
      await p.shot('2-доска-после');
    },
  },
  {
    name: 'kb',
    title: 'база знаний: черновик агента — записать или отклонить; дерево страниц',
    async run(p) {
      await p.open('/?view=kb');
      p.that((await p.text('.kbart h1')).length > 0 && await p.count('.draft') === 1, 'на первой странице нет предложения агента');
      await p.shot('1-предложение');
      await p.clickText('.draft .btn', 'Открыть черновик');
      await p.wait(hasText, 'черновик открылся', 12000, '.kbart h1', 'Среды и синк');
      p.that(await p.count('.kbi .m.w') === 1, 'пометка «черновик» в дереве не одна');
      await p.shot('2-черновик');
      await p.clickText('.draft .btn', 'Записать');
      await p.wait(() => document.querySelectorAll('.draft').length === 0 && (document.querySelector('.kbart')?.textContent ?? '').includes('Проект опознаётся по git remote'), 'раздел записан');
      p.that(await p.count('.kbi .m.w') === 0, 'пометка «черновик» осталась в дереве');
      p.that((await p.text('.toast')).includes('записан в базу'), 'тост о записи не показан');
      await p.shot('3-записали');
      await p.clickText('.kbi', 'Как отпускать релиз');
      await p.wait(hasText, 'страница по клику в дереве', 12000, '.kbart h1', 'Как отпускать релиз');
      await p.reload();
      await p.clickText('.draft .btn', 'Открыть черновик');
      await p.clickText('.draft .btn', 'Отклонить');
      await p.wait(() => ![...document.querySelectorAll('.kbi')].some((x) => (x.textContent ?? '').includes('Среды и синк')), 'отклонённый черновик остался в дереве');
      p.that((await p.text('.kbart h1')) !== 'Среды и синк', 'после отклонения осталась открыта страница черновика');
    },
  },
  {
    name: 'search',
    title: 'поиск: группы, фильтры по виду и среде, пустой результат, переход в сессию',
    async run(p) {
      await p.open('/?view=search');
      await p.wait(() => document.querySelectorAll('.sgroup').length === 3, 'три группы результатов');
      p.that(await p.count('.sres mark') > 0, 'совпадения не подсвечены');
      const total = await p.count('.srow2');
      await p.shot('1-поиск');
      await p.clickText('.sfilt .frow', 'Задачи');
      await p.wait(() => document.querySelectorAll('.sgroup').length === 2, 'группа «Задачи» не снялась');
      await p.clickText('.sfilt .frow', 'Задачи');
      await p.wait(() => document.querySelectorAll('.sgroup').length === 3, 'группа «Задачи» не вернулась');
      await p.clickText('.sfilt .frow', 'Здесь');
      await p.wait((n) => document.querySelectorAll('.srow2').length < n, 'фильтр по среде не сузил поиск', 12000, total);
      await p.shot('2-фильтры');
      await p.clickText('.sfilt .frow', 'Везде');
      await p.type('.srch input', 'снапшот');
      await p.wait(() => document.querySelectorAll('.srow2').length > 0 && (document.querySelector('.srch .dim')?.textContent ?? '').match(/· \d+,\d+ с$/) !== null, 'результаты по новому запросу');
      await p.type('.srch input', 'zzzzqqqq');
      await p.wait(() => (document.querySelector('.sres')?.textContent ?? '').includes('Ничего не нашлось'), 'нет подсказки про пустой результат');
      await p.shot('3-пусто');
      await p.type('.srch input', 'контекст');
      await p.wait(() => document.querySelectorAll('.srow2').length > 0, 'результаты вернулись');
      await p.click('.srow2');
      await p.wait(() => !!document.querySelector('.feed') && location.search.includes('view=session'), 'переход в сессию из поиска');
    },
  },
  {
    name: 'side',
    title: 'сайдбар: скрыть кнопкой, вернуть; Ctrl+B — то же',
    async run(p) {
      await p.open('/');
      const chat = async (): Promise<number> => p.ev(() => Math.round(document.querySelector('.chat')?.getBoundingClientRect().width ?? 0));
      const wide = await chat();
      await p.click('[aria-label="Скрыть сайдбар"]');
      await p.wait(() => !document.querySelector('aside.side') && !!document.querySelector('.railbtn'), 'сайдбар скрыт, на его месте кнопка «показать»');
      const narrowChat = await chat();
      p.that(narrowChat > wide + 250, `лента должна расшириться: было ${wide}, стало ${narrowChat}`);
      p.that((await p.text('.mhead .ttl')).length > 0, 'шапка сессии пропала');
      await p.shot('1-скрыт');
      await p.click('.railbtn');
      await p.wait(() => !!document.querySelector('aside.side') && !document.querySelector('.railbtn'), 'сайдбар вернулся');
      p.that(await chat() === wide, `лента не вернулась к ${wide}`);
      // Ctrl+B — событие клавиатуры с модификатором
      await p.ev(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true })));
      await p.wait(() => !!document.querySelector('.railbtn'), 'Ctrl+B не скрыл сайдбар');
      await p.ev(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true })));
      await p.wait(() => !!document.querySelector('aside.side'), 'Ctrl+B не вернул сайдбар');
    },
  },
  {
    name: 'narrow',
    title: 'узкое окно 800×700: сайдбар свёрнут сам, композер без усилия и доступа, дерево базы знаний целое, доска прокручивается',
    size: [800, 700],
    async run(p) {
      await p.open('/');
      p.that(!await p.ev(() => !!document.querySelector('aside.side')) && await p.ev(() => !!document.querySelector('.railbtn')), 'в узком окне сайдбар должен стартовать свёрнутым');
      const shown = (sel: string): Promise<boolean> => p.ev((x) => { const e = document.querySelector(x); return !!e && getComputedStyle(e).display !== 'none'; }, sel);
      p.that(!(await shown('.cbar [data-pick="effort"]')) && !(await shown('.cbar [data-pick="access"]')), 'в узком композере усилие и доступ должны скрыться');
      p.that(await shown('.cbar [data-pick="model"]'), 'модель в композере должна остаться');
      p.that(await p.ev(() => document.querySelector('.colc') !== null), 'колонка карточек пропала');
      await p.shot('1-сессия');
      await p.click('.railbtn');
      await p.wait(() => !!document.querySelector('aside.side'), 'сайдбар открыт кнопкой');
      await p.click('[aria-label="Скрыть сайдбар"]');
      await p.wait(() => !document.querySelector('aside.side'), 'сайдбар скрыт кнопкой');
      await p.open('/?view=kb');
      const tree = await p.ev(() => [...document.querySelectorAll('.kbi .nm')].map((x) => ({ name: x.textContent ?? '', cut: x.scrollWidth > x.clientWidth + 1 })));
      p.that(tree.every((x) => !x.cut), `названия в дереве обрезаны: ${JSON.stringify(tree.filter((x) => x.cut))}`);
      p.that((await p.ev(() => Math.round(document.querySelector('.kbart')?.getBoundingClientRect().width ?? 0))) >= 300, 'статья базы знаний уже 300 px');
      p.that((await p.text('.kbtree')).includes('Правки и снимки стенда'), 'название страницы в дереве не целиком');
      await p.shot('2-база-знаний');
      await p.open('/?view=tasks');
      p.that(await p.ev(() => { const k = document.querySelector('.kanban'); return !!k && k.scrollWidth > k.clientWidth; }), 'доска задач должна прокручиваться вбок, а не мяться');
      await p.shot('3-задачи');
    },
  },
  {
    name: 'panel',
    title: 'панель 700×800: уже планшетного порога — раскладка телефона',
    size: [700, 800],
    async run(p) {
      await p.open('/');
      await p.wait(() => !!document.querySelector('.phone') && document.querySelectorAll('.ptab').length === 4, 'раскладка телефона');
      p.that(!await p.ev(() => !!document.querySelector('aside.side')), 'в раскладке телефона не должно быть сайдбара');
      p.that(await p.ev(() => document.documentElement.scrollWidth <= window.innerWidth), 'страница уехала вбок');
      await p.shot('1-панель');
    },
  },
  {
    name: 'phone',
    title: 'телефон · PWA: вкладки, реплика, разрешение, новая сессия, «Ещё»',
    size: [390, 844],
    async run(p) {
      await p.open('/?ptab=s');
      p.that(await p.count('.ptab') === 4 && await p.count('.prow') > 0, 'вкладки или список сессий не отрисовались');
      await p.shot('1-сессии');
      await p.clickText('.prow', 'редизайн клиента');
      await p.wait(hasText, 'лента сессии', 12000, '.phead', 'редизайн клиента');
      p.that(await p.count('.pfeed > *') > 0, 'лента на телефоне пуста');
      await p.type('textarea.ctext', 'Прогони тесты');
      await p.click('.send');
      await p.wait(() => [...document.querySelectorAll('.pperm')].some((x) => (x.textContent ?? '').includes('npm test')), 'карточка разрешения на телефоне', 15000);
      await p.shot('2-разрешение');
      // последняя карточка (в ленте уже есть прежняя) — её и разрешаем
      await p.ev(() => { const card = [...document.querySelectorAll('.pperm')].pop(); const b = card && [...card.querySelectorAll<HTMLButtonElement>('.pbtn')].find((x) => (x.textContent ?? '').includes('Разрешить')); if (!b) throw new Error('нет «Разрешить» в последней карточке'); b.click(); });
      await p.wait(() => (document.querySelector('.pfeed')?.textContent ?? '').includes('1260 тестов'), 'итог на телефоне', 15000);
      await p.shot('3-итог');
      await p.click('.ptab:nth-child(3)');
      await p.wait(hasText, 'вкладка «Задачи»', 12000, '.phead', 'Задачи');
      // у задачи «Правая колонка карточек» сессия — «редизайн клиента»
      await p.clickText('.pstep', 'Правая колонка карточек');
      await p.wait(hasText, 'из задачи в сессию', 12000, '.phead', 'редизайн клиента');
      await p.click('.ptab:nth-child(4)');
      await p.wait(hasText, 'вкладка «Ещё»', 12000, '.phead', 'Ещё');
      await p.clickText('.pni', 'База знаний');
      await p.wait(() => document.querySelectorAll('.pni').length > 3, 'список страниц базы знаний');
      await p.clickText('.pni', 'Как отпускать релиз');
      await p.wait(hasText, 'страница базы знаний', 12000, '.phead', 'Как отпускать релиз');
      await p.shot('4-база-знаний');
      await p.click('.ptab:nth-child(1)');
      await p.clickText('.phead .btn', 'Новая');
      await p.wait(() => !!document.querySelector('.pcbox textarea.ctext') && (document.querySelector('.phead')?.textContent ?? '').includes('Новая сессия'), 'новая сессия на телефоне');
      await p.type('textarea.ctext', 'Занеси это в backlog');
      await p.click('.send');
      await p.wait(() => (document.querySelector('.phead .tt b')?.textContent ?? '') === 'Занеси это в backlog' && (document.querySelector('.pfeed')?.textContent ?? '').includes('Занеси это в backlog'), 'реплика в новой сессии', 10000);
      await p.wait(() => (document.querySelector('.pfeed')?.textContent ?? '').includes('Заношу в'), 'ответ агента на телефоне', 15000);
      await p.shot('5-новая-сессия');
    },
  },
];

const argv = process.argv.slice(2);
if (argv.includes('--list')) {
  for (const s of SCENARIOS) console.log(`${s.name.padEnd(12)} ${s.title}`);
  process.exit(0);
}
const wanted = argv.filter((a) => !a.startsWith('-'));
const selected = wanted.length ? SCENARIOS.filter((s) => wanted.includes(s.name)) : SCENARIOS;
const unknown = wanted.filter((w) => !SCENARIOS.some((s) => s.name === w));
if (unknown.length) { console.error(`нет сценариев: ${unknown.join(', ')} (список: --list)`); process.exit(2); }
mkdirSync(OUT, { recursive: true });

const chromium = findChromium();
if (!chromium) { console.error('не нашёл Chromium (PERIMETER_CHROMIUM — путь вручную)'); process.exit(2); }
const browser = await chromiumLauncher(chromium, { display: 'headless' })();
let failed = 0;
try {
  const cdp = await Cdp.connect(browser.wsUrl);
  const problems = new Map<string, string[]>();
  cdp.on((e) => {
    const p = e.params as { exceptionDetails?: { exception?: { description?: string }; text?: string }; type?: string; args?: Array<{ value?: unknown; description?: string }> };
    const key = e.sessionId ?? '';
    if (e.method === 'Runtime.exceptionThrown') problems.set(key, [...(problems.get(key) ?? []), p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text ?? 'исключение']);
    if (e.method === 'Runtime.consoleAPICalled' && p.type === 'error') problems.set(key, [...(problems.get(key) ?? []), (p.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' ')]);
  });
  for (const sc of selected) {
    const { targetId } = (await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    const { sessionId } = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    const started = Date.now();
    try {
      await sc.run(new Page(cdp, sessionId, sc.name, sc.size ?? [1440, 900]));
      const errs = problems.get(sessionId) ?? [];
      if (errs.length) throw new Error(`ошибки в консоли страницы:\n    ${errs.join('\n    ')}`);
      console.log(`ok    ${sc.name.padEnd(12)} ${sc.title} · ${((Date.now() - started) / 1000).toFixed(1)} с`);
    } catch (err) {
      failed++;
      console.log(`FAIL  ${sc.name.padEnd(12)} ${(err as Error).message} · ${((Date.now() - started) / 1000).toFixed(1)} с`);
    } finally {
      problems.delete(sessionId);
      await cdp.send('Target.closeTarget', { targetId });
    }
  }
  cdp.close();
} finally {
  // дождаться выхода браузера: SIGTERM не убивает headless Chromium, а SIGKILL приходит через 3 с — иначе сирота
  // с профилем (07.12: 24 брошенных Chromium грузили общую с продом машину)
  browser.kill();
  await Promise.race([browser.exited, new Promise((r) => setTimeout(r, 5000))]);
}
console.log(`снимки: ${OUT}`);
process.exit(failed ? 1 : 0);
