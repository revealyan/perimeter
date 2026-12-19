// Карточка «Браузер» на живых данных (этап 3, Э3-3): Chromium запущен на машине хоста (сервер или «Этот компьютер»),
// сюда идут кадры JPEG (event:rb.frame — прямо в <img>, минуя рендер React), отсюда — мышь и клавиатура (cmd:rb.input
// с масштабом «кадр → контейнер», lib/rbrowser.ts). Подписка — с подтверждением кадров (cmd:rb.ack после отрисовки:
// в пути не больше одного кадра, всегда самый свежий). Браузер — свойство машины, не сессии; живёт, пока его не
// закрыли (или 30 минут без зрителей — как в бете), карточку можно убрать и вернуть, reconnect — attach заново.
// Право — по таблице протокола (rb.* — admin): без него карточка честно говорит «недоступно по правам».
import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import type { RbInput } from '@perimeter/protocol';
import { useConsole } from '../app/Console';
import type { LiveSource } from '../data/live';
import { panelError, type RbInfo } from '../lib/panels';
import { cdpButton, cdpModifiers, fitFrame, keyInput, rbAddress, rbDisplayUrl, rbViewport, toFramePoint, wheelDelta } from '../lib/rbrowser';
import { CardBar, NoRight, Offline, Tool, usePanel } from './LiveCards';
import { Icon } from './Icon';

export type RbPhase = 'starting' | 'on' | 'exited' | 'error';
interface RbPage { url: string; title: string; loading: boolean; canGoBack?: boolean; canGoForward?: boolean }

/** Карточка «Браузер» на живых данных: без права — «недоступно»; нет связи — честно; иначе — тело по поколению соединения. */
export function LiveBrowserCard(): ReactNode {
  const { source, allowed, online, right } = usePanel('cmd:rb.open');
  if (!source) return null;
  if (!allowed) return <NoRight right={right!} what="Браузер на сервере" verb="открывает" />;
  if (!online) return <Offline />;
  // ключ — поколение соединения: после обрыва подписчики панелей на хосте отписаны (hub.detach) — браузер подключается заново
  return <BrowserBody key={source.connGeneration} source={source} />;
}

/**
 * Тело: один браузер (rbId) на карточку; кадры — в <img> без рендера (img.src + ack после decode); ввод — событиями
 * сцены → координаты кадра. Вид (BrowserView) — чистый: рендер в строку в тестах.
 */
function BrowserBody({ source }: { source: LiveSource }): ReactNode {
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  const viewRef = useRef(rbViewport(640, 480));
  const rbRef = useRef<string | null>(null);
  const offRef = useRef<(() => void) | null>(null);
  const phaseRef = useRef<RbPhase>('starting');
  const [phase, setPhaseState] = useState<RbPhase>('starting');
  const setPhase = (p: RbPhase): void => { phaseRef.current = p; setPhaseState(p); };
  const [frame, setFrame] = useState<{ w: number; h: number } | null>(null);
  const [hasFrame, setHasFrame] = useState(false);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [page, setPage] = useState<RbPage>({ url: '', title: '', loading: false });
  const [addr, setAddr] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** «заново» после закрытия или ошибки */
  const [attempt, setAttempt] = useState(0);
  /** очередная точка мыши (pointermove пачкой — не больше одной команды в кадр) */
  const moveRef = useRef<RbInput | null>(null);
  const rafRef = useRef(0);
  const frameRef = useRef(frame);
  frameRef.current = frame;

  /** номер запуска: эффект монтирования в StrictMode срабатывает дважды — запущенный раньше и отменённый не открывает браузер заново (иначе два) */
  const runGen = useRef(0);
  const send = (input: RbInput): void => { const id = rbRef.current; if (id && phaseRef.current === 'on') void source.rbInput(id, input).catch(() => undefined); };
  const flushMove = (): void => { rafRef.current = 0; const m = moveRef.current; moveRef.current = null; if (m) send(m); };

  /** Подписка на поток браузера: кадр → <img> → ack; state → адрес/заголовок; exit → «закрыт». */
  const listen = (rbId: string): void => {
    rbRef.current = rbId;
    offRef.current?.();
    offRef.current = source.onRb(rbId, (ev) => {
      if (ev.type === 'frame') {
        const img = imgRef.current;
        if (img) {
          // кадр — прямо в <img> (без рендера); первый кадр приходит раньше, чем карточка успела перейти в «on»
          img.src = `data:image/jpeg;base64,${ev.data}`;
          // кадр показан — просим следующий (хост держит в пути не больше одного: задержка не копится)
          void img.decode().catch(() => undefined).finally(() => { if (rbRef.current === rbId) void source.rbAck(rbId); });
        } else void source.rbAck(rbId);
        setHasFrame(true);
        setFrame((f) => (f && f.w === ev.width && f.h === ev.height ? f : { w: ev.width, h: ev.height }));
        return;
      }
      if (ev.type === 'state') {
        setPage({ url: ev.url, title: ev.title, loading: ev.loading, ...(ev.canGoBack !== undefined ? { canGoBack: ev.canGoBack } : {}), ...(ev.canGoForward !== undefined ? { canGoForward: ev.canGoForward } : {}) });
        if (typeof document !== 'undefined' && document.activeElement !== urlRef.current) setAddr(rbDisplayUrl(ev.url));
        return;
      }
      // закрыли (из другого окна, по простою), упал, хост остановлен
      offRef.current?.(); offRef.current = null;
      rbRef.current = null;
      setHasFrame(false); setFrame(null);
      setPage({ url: '', title: '', loading: false });
      setError(ev.reason ? `Браузер на сервере закрылся: ${ev.reason}` : null);
      setPhase('exited');
    });
  };

  const applyInfo = (b: RbInfo): void => { setPage({ url: b.url, title: b.title, loading: true }); setAddr(rbDisplayUrl(b.url)); };

  /**
   * Браузер карточки: живой на сервере (подхватить — list, attach) или новый; forceOpen — только новый («заново»).
   * gen — номер запуска: пока шёл, карточку перемонтировали или запустили заново — результат не нужен (открытый
   * браузер закрываем, чтобы не остался сиротой).
   */
  const run = async (gen: number, forceOpen: boolean, url?: string): Promise<void> => {
    const stale = (): boolean => gen !== runGen.current;
    setPhase('starting');
    setError(null);
    try {
      if (!forceOpen) {
        const alive = (await source.rbList())[0];
        if (stale()) return;
        if (alive) {
          try { const info = await source.rbAttach(alive.rbId, true); if (stale()) return; applyInfo(info); listen(alive.rbId); setPhase('on'); return; } catch (e) { if ((e as { code?: string }).code !== 'RB_NOT_FOUND') throw e; } // закрыли между list и attach — новый
        }
      }
      const v = viewRef.current;
      const b = await source.rbOpen({ ...(url !== undefined && url !== '' ? { url } : {}), width: v.width, height: v.height, quality: 60, ackFrames: true });
      if (stale()) { void source.rbClose(b.rbId).catch(() => undefined); return; } // перемонтировали, пока открывался: новый запуск подхватит живой через list
      applyInfo(b);
      listen(b.rbId);
      setPhase('on');
      stageRef.current?.focus();
    } catch (e) {
      if (stale()) return;
      offRef.current?.(); offRef.current = null; rbRef.current = null;
      setError(panelError(e));
      setPhase('error');
    }
  };

  // монтирование: размер сцены → размер окна браузера; подхватить живой или открыть новый (about:blank)
  useEffect(() => {
    const el = stageRef.current;
    if (el) { const r = el.getBoundingClientRect(); setStage({ w: r.width, h: r.height }); viewRef.current = rbViewport(r.width, r.height); }
    const gen = ++runGen.current;
    void run(gen, false);
    return () => { if (gen === runGen.current) runGen.current++; offRef.current?.(); offRef.current = null; rbRef.current = null; if (rafRef.current) cancelAnimationFrame(rafRef.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  // «заново»: чистый кадр, новый браузер
  useEffect(() => {
    if (attempt === 0) return;
    setHasFrame(false); setFrame(null);
    void run(++runGen.current, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  // размер по контейнеру: изменился — хосту (с задержкой: колонка дёргается при перетаскивании)
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setStage({ w: r.width, h: r.height });
      const v = rbViewport(r.width, r.height);
      if (v.width === viewRef.current.width && v.height === viewRef.current.height) return;
      viewRef.current = v;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; const id = rbRef.current; if (id && phaseRef.current === 'on') void source.rbResize(id, v.width, v.height).catch(() => undefined); }, 250);
    });
    ro.observe(el);
    return () => { ro.disconnect(); if (timer) clearTimeout(timer); };
  }, [source]);

  // колесо — нативным слушателем: React вешает wheel пассивно, а прокрутку колонки надо гасить
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent): void => {
      const img = imgRef.current;
      const f = frameRef.current;
      if (!img || !f || phaseRef.current !== 'on') return;
      const q = toFramePoint({ x: e.clientX, y: e.clientY }, img.getBoundingClientRect(), f);
      e.preventDefault();
      send({ kind: 'mouse', type: 'wheel', x: q.x, y: q.y, ...wheelDelta(e, f.h) });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    const url = rbAddress(addr);
    const id = rbRef.current;
    if (id && phaseRef.current === 'on') { void source.rbNavigate(id, { url }).catch((err: unknown) => setError(panelError(err))); stageRef.current?.focus(); }
    else void run(++runGen.current, true, url);
  };
  const close = (): void => {
    const id = rbRef.current;
    offRef.current?.(); offRef.current = null; rbRef.current = null;
    setHasFrame(false); setFrame(null);
    setPage({ url: '', title: '', loading: false }); setAddr('');
    setPhase('exited');
    if (id) void source.rbClose(id).catch(() => undefined); // подписчик отписан — exit придёт другим окнам
  };
  const again = (): void => { setError(null); setAddr(''); setAttempt((n) => n + 1); };
  const nav = (action: 'back' | 'forward' | 'reload' | 'stop'): void => { const id = rbRef.current; if (id) void source.rbNavigate(id, { action }).catch((err: unknown) => setError(panelError(err))); };

  return (
    <BrowserView
      phase={phase} frame={frame} hasFrame={hasFrame} stage={stage} page={page} addr={addr} error={error}
      stageRef={stageRef} imgRef={imgRef} urlRef={urlRef}
      onAddr={setAddr} onSubmit={submit} onBack={() => nav('back')} onForward={() => nav('forward')} onReload={() => nav(page.loading ? 'stop' : 'reload')}
      onClose={close} onAgain={again} onOpen={() => void run(++runGen.current, true, addr.trim() ? rbAddress(addr) : undefined)}
      onInput={send}
      onMove={(input) => { moveRef.current = input; if (!rafRef.current) rafRef.current = requestAnimationFrame(flushMove); }}
    />
  );
}

interface ViewProps {
  phase: RbPhase; frame: { w: number; h: number } | null; hasFrame: boolean; stage: { w: number; h: number }; page: RbPage; addr: string; error: string | null;
  /** src кадра (data:image/jpeg;base64,…): тело ставит его прямо в <img> без рендера, видом — только для статической отрисовки */
  src?: string;
  stageRef: RefObject<HTMLDivElement | null>; imgRef: RefObject<HTMLImageElement | null>; urlRef: RefObject<HTMLInputElement | null>;
  onAddr: (s: string) => void; onSubmit: (e: FormEvent) => void; onBack: () => void; onForward: () => void; onReload: () => void; onClose: () => void; onAgain: () => void; onOpen: () => void;
  onInput: (input: RbInput) => void; onMove: (input: RbInput) => void;
}

/** Вид карточки: строка (назад/вперёд/обновить, адрес, закрыть) и сцена с кадром; состояния — старт, закрыт, ошибка. Чистый — рендер в строку. */
export function BrowserView(p: ViewProps): ReactNode {
  const { phase, page, hasFrame, stage, frame } = p;
  const on = phase === 'on';
  /** Кадр вписывается в сцену без растяжения (уменьшается, не увеличивается). */
  const box = frame && stage.w > 0 ? fitFrame(stage, frame) : null;
  const point = (e: { clientX: number; clientY: number }): { x: number; y: number } | null => {
    const img = p.imgRef.current;
    const f = frame;
    return img && f ? toFramePoint({ x: e.clientX, y: e.clientY }, img.getBoundingClientRect(), f) : null;
  };
  const mods = (e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): Record<string, number> => { const m = cdpModifiers(e); return m ? { modifiers: m } : {}; };
  return (
    <div className="c-b rb-card" data-live="rb" data-phase={phase} data-frame={frame ? `${frame.w}×${frame.h}` : ''} data-url={page.url} data-title={page.title}>
      <CardBar tools={on
        ? <><Tool label="Назад" icon="back" onClick={p.onBack} /><Tool label="Вперёд" icon="arrow" onClick={p.onForward} /><Tool label={page.loading ? 'Остановить' : 'Обновить'} icon="refresh" onClick={p.onReload} /><Tool label="Закрыть браузер" icon="x" onClick={p.onClose} /></>
        : phase === 'exited' ? <Tool label="Открыть заново" icon="refresh" onClick={p.onAgain} /> : undefined}>
        <Icon n="globe" /><span className="lnk">на сервере</span>{page.title && <span className="n">· {page.title}</span>}
      </CardBar>
      <form className="rb-addr" onSubmit={p.onSubmit} role="search" aria-label="Адрес в браузере на сервере">
        <Icon n={page.loading && on ? 'refresh' : 'server'} s className={page.loading && on ? 'spin' : undefined} />
        <input ref={p.urlRef} data-live="rb-url" value={p.addr} onChange={(e) => p.onAddr(e.target.value)} onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => { if (e.key === 'Escape') { p.onAddr(rbDisplayUrl(page.url)); e.currentTarget.blur(); } }}
          placeholder="адрес или поиск — откроется на сервере" aria-label="Адрес" spellCheck={false} disabled={phase === 'starting'} />
      </form>
      <div
        ref={p.stageRef} className={`rb-stage${on ? ' on' : ''}`} data-live="rb-stage" tabIndex={0} role="application" aria-label="Браузер на сервере"
        onPointerMove={on ? (e) => { const q = point(e); if (q) p.onMove({ kind: 'mouse', type: 'move', x: q.x, y: q.y, button: e.buttons & 1 ? 'left' : e.buttons & 2 ? 'right' : 'none', ...mods(e) }); } : undefined}
        onPointerDown={on ? (e) => { const q = point(e); if (!q) return; e.currentTarget.focus(); e.currentTarget.setPointerCapture(e.pointerId); p.onInput({ kind: 'mouse', type: 'down', x: q.x, y: q.y, button: cdpButton(e.button), clickCount: Math.min(Math.max(e.detail || 1, 1), 3), ...mods(e) }); } : undefined}
        onPointerUp={on ? (e) => { const q = point(e); if (!q) return; p.onInput({ kind: 'mouse', type: 'up', x: q.x, y: q.y, button: cdpButton(e.button), clickCount: Math.min(Math.max(e.detail || 1, 1), 3), ...mods(e) }); } : undefined}
        onContextMenu={(e) => { if (on) e.preventDefault(); }}
        onKeyDown={on ? (e) => { const k = keyInput(e, 'down'); if (!k) return; e.preventDefault(); e.stopPropagation(); p.onInput(k); } : undefined}
        onKeyUp={on ? (e) => { const k = keyInput(e, 'up'); if (!k) return; e.preventDefault(); e.stopPropagation(); p.onInput(k); } : undefined}
        onPaste={on ? (e) => { const text = e.clipboardData.getData('text'); if (text) { e.preventDefault(); p.onInput({ kind: 'text', text: text.slice(0, 5000) }); } } : undefined}
      >
        <img ref={p.imgRef} className="rb-frame" data-live="rb-frame" alt="" draggable={false} {...(p.src ? { src: p.src } : {})} style={box && hasFrame ? { width: box.w, height: box.h } : { display: 'none' }} />
        {on && !hasFrame && <div className="rb-note"><Icon n="server" s />Ждём первый кадр с сервера…</div>}
        {phase === 'starting' && <div className="rb-note" role="status"><Icon n="refresh" s className="spin" />Запускаем Chromium на сервере…</div>}
        {phase === 'exited' && (
          <div className="rb-note" data-live="rb-exited">
            <Icon n="globe" />
            <div>браузер закрыт{p.error ? ` · ${p.error}` : ''} · <button type="button" className="lnk2" onClick={p.onAgain}>открыть заново</button></div>
            <div className="dim rb-lead">Chromium запускается на сервере, сюда идёт картинка, отсюда — мышь и клавиатура. Сайты видят IP сервера, а localhost — это localhost сервера.</div>
          </div>
        )}
        {phase === 'error' && (
          <div className="rb-note" data-live="rb-error" role="alert">
            <Icon n="warn" />
            <div>{p.error}</div>
            <button type="button" className="lnk2" onClick={p.onAgain}>Заново</button>
          </div>
        )}
      </div>
    </div>
  );
}
