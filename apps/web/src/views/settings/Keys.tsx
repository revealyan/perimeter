// Настройки → «Ключи GitHub» (Н3, 22.12; живой режим при сервере с возможностью `keys` — бета всегда, хост v2 — ЭП-7).
// «Что нужно взять с сервера» (как «Ключи сервера» старого окна, ServerKeys.tsx): открытые SSH-ключи пользователя службы
// (cmd:keys.list — список в источнике, live.keys) — скопировать в GitHub → Settings → SSH keys или в authorized_keys
// другой машины; «Создать ключ» (cmd:keys.create: ed25519 без пароля, новый — на экран с «Скопировать»); «Проверить»
// (cmd:keys.check: пускает ли GitHub этого пользователя, до 45 с). Только открытые части — приватные ключи сервер не
// покидает. Права — по таблице протокола (keys.* — admin): телефон и устройство без admin читают, кнопок не видят.
// Подставного кадра нет — заметка. Формы и слова — как в бете; живые клики — на стенде scripts/beta-ui-shot.mts.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { LiveSource } from '../../data/live';
import { useConsole } from '../../app/Console';
import { GITHUB_NEW_KEY, githubKeyOf, keyTypeLabel, keysError, type GithubCheck, type ServerKey } from '../../lib/keys';
import { Icon } from '../../components/Icon';
import { Btn, PageHead, SecHead, SetRow } from '../../components/primitives';

function copyText(text: string): void { try { void navigator.clipboard?.writeText(text); } catch { /* буфер недоступен — ключ виден на экране */ } }
function openExternal(url: string): void { window.open(url, '_blank', 'noopener'); }

export function Keys({ readOnly = false }: { readOnly?: boolean }) {
  const c = useConsole();
  if (c.source) return <LiveKeys live={c.source} readOnly={readOnly} />;
  return (
    <section className="page keys" data-live="keys-mock">
      <PageHead title="Ключи GitHub" sub="Открытые SSH-ключи пользователя службы: добавить в GitHub или на другую машину · приватные остаются на сервере" />
      <div className="dim" style={{ padding: '18px 2px', fontSize: 14 }}>Ключи читает сервер: раздел работает в живом режиме — <code>?live=&lt;адрес хаба&gt;</code>, из приложения или с публичного адреса.</div>
    </section>
  );
}

/** Строка ключа: файл .pub, бейджи («для GitHub», «без приватного»), отпечаток и открытый ключ целиком; действие — «Скопировать». */
export function KeyRow({ k, copied, onCopy }: { k: ServerKey; copied: boolean; onCopy?: (k: ServerKey) => void }) {
  const id = k.fingerprint || k.file;
  return (
    <div className="set keys-row" data-live="key" data-file={k.file} data-github={k.github ? '1' : '0'} data-private={k.hasPrivate ? '1' : '0'}>
      <span className="tt">
        <b>
          <code className="mono">~/.ssh/{k.file}.pub</code>
          {k.github && <span className="st ok" data-live="key-github" title="ssh возьмёт этот ключ для github.com" style={{ marginLeft: 8 }}><Icon n="check" s />для GitHub</span>}
          {!k.hasPrivate && <span className="st w" data-live="key-no-private" title="рядом нет приватной части — войти с ним отсюда нельзя" style={{ marginLeft: 8 }}><Icon n="warn" s />без приватного</span>}
        </b>
        <small>
          <span style={{ display: 'block', wordBreak: 'break-word' }}><code className="mono">{k.fingerprint}</code>{k.comment ? ` · ${k.comment}` : ''} · {keyTypeLabel(k.type)}</span>
          <code className="mono" style={{ display: 'block', marginTop: 4, wordBreak: 'break-all', fontSize: 12 }} data-live="key-public">{k.publicKey}</code>
        </small>
      </span>
      {onCopy && <Btn sm onClick={() => onCopy(k)} data-live="key-copy" data-key-id={id}>{copied ? <><Icon n="check" s /> скопирован</> : 'Скопировать'}</Btn>}
    </div>
  );
}

/** Отказ словами — с role=alert; ничего не было — ничего. */
export function KeysError({ e, kind }: { e: unknown; kind?: string }) {
  if (e === null || e === undefined) return null;
  return <div className="tnote err" role="alert" data-live={kind ?? 'keys-error'}>{keysError(e)}</div>;
}

/** Итог проверки GitHub словами: пускает (с логином) или почему нет; known_hosts дописан — заметка. */
export function CheckNote({ check }: { check: GithubCheck }) {
  return (
    <div className={`tnote ${check.ok ? 'ok' : 'err'}`} role="status" data-live="key-check-result" data-ok={check.ok ? '1' : '0'}>
      {check.ok ? <Icon n="check" s /> : <Icon n="warn" s />} {check.message}
      {check.hostKeysAdded && <span className="dim"> · ключи хоста github.com записаны в known_hosts (опубликованные GitHub)</span>}
    </div>
  );
}

export function LiveKeys({ live, readOnly = false }: { live: LiveSource; readOnly?: boolean }) {
  const [created, setCreated] = useState<ServerKey | null>(null);
  const [check, setCheck] = useState<GithubCheck | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [checkError, setCheckError] = useState<unknown>(null);
  const [busy, setBusy] = useState<'create' | 'check' | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const admin = live.can('admin');
  const canChange = admin && !readOnly;
  const sub = useCallback((fn: () => void) => live.subscribe(fn), [live]);
  // третий аргумент — тот же снимок: серверному рендеру (тесты в строку) нужен getServerSnapshot
  const keys = useSyncExternalStore(sub, () => live.keys, () => live.keys);
  const online = live.access === 'ready' || live.access === 'local';

  const load = useCallback(() => { live.loadKeys().catch((e: unknown) => setError(e)); }, [live]);
  useEffect(() => { if (live.keys === null) load(); }, [live, load, live.keysStamp]); // eslint-disable-line react-hooks/exhaustive-deps

  const copy = (k: ServerKey): void => {
    copyText(k.publicKey);
    setCopied(k.fingerprint || k.file);
    setTimeout(() => setCopied((cur) => (cur === (k.fingerprint || k.file) ? null : cur)), 2000);
  };
  const create = (): void => {
    setBusy('create'); setError(null); setCheck(null);
    live.keysCreate().then((k) => { setCreated(k); copy(k); }, (e: unknown) => setError(e)).finally(() => setBusy(null));
  };
  const runCheck = (): void => {
    setBusy('check'); setCheckError(null); setCheck(null);
    live.keysCheck().then(setCheck, (e: unknown) => setCheckError(e)).finally(() => setBusy(null));
  };

  const list = keys ?? [];
  const gh = githubKeyOf(list);
  return (
    <section className="page keys" style={{ paddingBottom: 14 }} data-live="keys" data-admin={admin ? '1' : '0'} data-readonly={readOnly ? '1' : '0'}>
      <PageHead title="Ключи GitHub" sub="Открытые SSH-ключи пользователя службы: добавить в GitHub или на другую машину · приватные остаются на сервере">
        {canChange && <Btn icon="plus" onClick={create} disabled={busy !== null || !online} data-live="key-create">{busy === 'create' ? 'Создаю…' : 'Создать ключ'}</Btn>}
      </PageHead>
      <SecHead small="что взять отсюда" style={{ marginTop: 4 }}>Ключи</SecHead>
      {!online && <div className="tnote" data-live="keys-offline">Нет связи с сервером — ключи покажутся, когда подключение поднимется.</div>}
      <KeysError e={error} />
      {!admin && <div className="dimnote"><Icon n="info" s /> Ключи читает и создаёт соединение с правом администратора — этот пульт только читает</div>}
      {admin && readOnly && <div className="dimnote"><Icon n="info" s /> С телефона ключи только читаются — создать и проверить можно с компьютера</div>}
      {keys === null && online && error === null && <div className="dimnote" data-live="keys-loading">Читаю ключи…</div>}
      {keys !== null && list.length === 0 && <div className="dimnote" data-live="keys-empty"><Icon n="key" s /> SSH-ключей у пользователя службы нет{canChange ? ' — «Создать ключ» заведёт ed25519 в ~/.ssh' : ''}</div>}
      {list.length > 0 && (
        <div data-live="key-list" data-count={list.length}>
          {list.map((k) => <KeyRow key={k.file} k={k} copied={copied === (k.fingerprint || k.file)} onCopy={copy} />)}
        </div>
      )}
      {created && (
        <>
          <SecHead small="новый ключ · добавьте его в GitHub" style={{ marginTop: 10 }}>Создан</SecHead>
          <div className="tnote ok" data-live="key-created" role="status">
            <KeyRow k={created} copied={copied === (created.fingerprint || created.file)} onCopy={copy} />
            <div style={{ marginTop: 8 }}>{created.github ? 'ssh возьмёт этот ключ для github.com сам.' : 'У сервера уже есть ~/.ssh/id_ed25519, новый ключ — id_ed25519_perimeter: для github.com укажите его в IdentityFile (в GitHub подойдёт и он).'}</div>
          </div>
        </>
      )}
      <SecHead small="ssh -T git@github.com с сервера · до 45 с" style={{ marginTop: 10 }}>Проверка</SecHead>
      <SetRow title="GitHub пускает этого пользователя?" sub={gh ? `пойдёт ключ ~/.ssh/${gh.file}` : 'ключа для github.com нет — создайте ключ и добавьте его в GitHub'}>
        {canChange && <Btn sm onClick={runCheck} disabled={busy !== null || !online} data-live="key-check">{busy === 'check' ? <><Icon n="refresh" s /> Проверяю…</> : 'Проверить'}</Btn>}
        {canChange && <button type="button" className="aa-link" onClick={() => openExternal(GITHUB_NEW_KEY)} data-live="key-github-link"><Icon n="ext" s /> добавить ключ в GitHub</button>}
        {canChange && <button type="button" className="aa-link" onClick={load} disabled={!online} data-live="key-refresh"><Icon n="refresh" s /> обновить</button>}
      </SetRow>
      <KeysError e={checkError} kind="key-check-error" />
      {check && <CheckNote check={check} />}
    </section>
  );
}
