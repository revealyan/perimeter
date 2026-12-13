// Страница спаривания (/pair#p=<pairId>&s=<секрет>) — телефон открывает её по QR из пульта: создаёт ключ устройства
// (неизвлекаемый, остаётся в этом браузере), присоединяется к талону и показывает код сверки; владелец сверяет его в
// пульте и подтверждает — страница входит в пульт. Спецификация §3.2. Стоит вне пульта: без сайдбара и состояния.
import { useEffect, useRef, useState } from 'react';
import { exportDeviceKey, parsePairLink } from '@perimeter/protocol';
import { HubClient } from '../lib/client';
import { defaultDeviceName, ensureDeviceKey, hubKeyOf, indexedDbKeyStore, platformLabel, signerOf } from '../lib/device';
import { mmss, pairFailureText, publicHubUrl } from '../lib/access';
import { CLIENT_INFO } from '../app/clientInfo';
import { Icon } from '../components/Icon';
import { Btn } from '../components/primitives';

type Phase = { kind: 'name' } | { kind: 'joining' } | { kind: 'code'; code: string; expiresAt: number } | { kind: 'done' } | { kind: 'failed'; title: string; text: string; retry: boolean };

export function PairPage({ ua = navigator.userAgent, hash = location.hash, host = location.host }: { ua?: string; hash?: string; host?: string } = {}) {
  const link = parsePairLink(hash);
  const [name, setName] = useState(() => defaultDeviceName(ua));
  const [phase, setPhase] = useState<Phase>(() => (link ? { kind: 'name' } : { kind: 'failed', title: 'Ссылка неполная', text: 'В ней нет кода спаривания. Откройте страницу по QR-коду из пульта: Настройки → Доступ → «Спарить по QR».', retry: false }));
  const client = useRef<HubClient | null>(null);
  useEffect(() => () => client.current?.close(), []);
  // другую ссылку открыли в той же вкладке: адрес отличается только фрагментом, документ не перезагружается —
  // перезагружаем сами, иначе на экране осталось бы состояние прежней ссылки (поймано стендом)
  useEffect(() => {
    const again = (): void => location.reload();
    window.addEventListener('hashchange', again);
    return () => window.removeEventListener('hashchange', again);
  }, []);

  const begin = (): void => {
    if (!link) return;
    setPhase({ kind: 'joining' });
    void (async () => {
      const store = indexedDbKeyStore();
      const hub = hubKeyOf(publicHubUrl());
      const key = await ensureDeviceKey(store, hub, { name, ua });
      let settled = false;
      const c = new HubClient({
        url: publicHubUrl(), client: { ...CLIENT_INFO, platform: platformLabel(ua) },
        auth: async () => signerOf(key),
        pairing: { pairId: link.pairId, secret: link.secret, name: key.name, ...(key.platform ? { platform: key.platform } : {}), pubkey: await exportDeviceKey(key.keys.publicKey) },
        onPairJoined: ({ code, expiresAt }) => { settled = true; setPhase({ kind: 'code', code, expiresAt }); },
        onPairFailed: (code) => { settled = true; const f = pairFailureText(code); setPhase({ kind: 'failed', ...f, retry: code === 'pair-failed' || code === 'UNAUTHORIZED' }); },
        onReady: () => { settled = true; setPhase({ kind: 'done' }); setTimeout(() => location.replace('/'), 1600); },
      });
      client.current = c;
      // ждали подтверждения, а его не было (срок талона вышел) — клиент блокируется сам, без onPairFailed
      c.onState(() => { if (c.blocked !== null && !settled) { settled = true; setPhase({ kind: 'failed', ...pairFailureText(c.blocked ?? ''), retry: true }); } });
      c.open();
    })().catch((e: unknown) => { const f = pairFailureText(String((e as Error)?.message ?? e)); setPhase({ kind: 'failed', title: f.title, text: f.text, retry: true }); });
  };

  return (
    <div className="win pairpage">
      <div className="paircard" data-phase={phase.kind}>
        <div className="logo" data-low>P</div>
        {phase.kind === 'failed' && (
          <>
            <h1>{phase.title}</h1>
            <p>{phase.text}</p>
            <div className="pairbtns">
              {phase.retry && <Btn primary onClick={() => location.reload()}>Повторить</Btn>}
              <Btn ghost onClick={() => location.replace('/')}>Открыть пульт</Btn>
            </div>
          </>
        )}
        {phase.kind === 'name' && (
          <>
            <h1>Спаривание с Perimeter</h1>
            <p className="pairhost">{host}</p>
            <p>Этот браузер получит собственный ключ. Вход — только по нему; отозвать можно в пульте одной кнопкой.</p>
            <label className="pairfield">
              <span>Название устройства</span>
              <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-label="Название устройства" />
            </label>
            <div className="pairbtns"><Btn primary disabled={!name.trim()} onClick={begin}>Получить код</Btn></div>
          </>
        )}
        {phase.kind === 'joining' && (
          <>
            <h1>Соединяюсь…</h1>
            <p><Icon n="restart" s /> Создаю ключ устройства и передаю его серверу.</p>
          </>
        )}
        {phase.kind === 'code' && <CodeStep code={phase.code} expiresAt={phase.expiresAt} />}
        {phase.kind === 'done' && (
          <>
            <h1>Готово</h1>
            <p>Устройство спарено. Открываю пульт…</p>
          </>
        )}
      </div>
    </div>
  );
}

function CodeStep({ code, expiresAt }: { code: string; expiresAt: number }) {
  const [left, setLeft] = useState(() => expiresAt - Date.now());
  useEffect(() => { const t = setInterval(() => setLeft(expiresAt - Date.now()), 500); return () => clearInterval(t); }, [expiresAt]);
  return (
    <>
      <h1>Сверьте код</h1>
      <div className="paircode" aria-label="Код сверки">{code}</div>
      <p>На экране пульта должен быть тот же код. Если совпадает — нажмите в пульте «Подтвердить».</p>
      <p className="pairwait" data-left={Math.max(0, left)}><i className="dot"></i> Ждём подтверждения{left > 0 ? ` · ${mmss(left)}` : ''}</p>
    </>
  );
}
