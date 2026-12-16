// Perimeter v2 на сервере по ssh подключения — та же одна команда, что в deploy/v2/README («curl | sh»): релиз с
// GitHub Releases (теги v2.*), сверка SHA256SUMS, systemd-службы, свой Node, Claude Code, Caddy с сертификатом.
// На сервере командует shim perimeter-v2 (status · pair · devices · revoke · update · rollback · uninstall-plan ·
// uninstall). Под root — системные службы под пользователем службы; не под root, но с sudo -n — так же; без sudo —
// службы самого пользователя (без портов 80/443, значит без домена и телефона).
// Спаривание: `pair --json` держит stdin открытым — подтверждение («y») пишем, когда владелец сверил код в окне.

import { randomBytes } from 'node:crypto';
import { resultMessage, sshConnect, sshExec, shq } from './server-install.mjs';

export { resultMessage, sshConnect, sshExec, shq };

export const INSTALL_URL = 'https://raw.githubusercontent.com/revealyan/perimeter/main/deploy/v2/install.sh';
export const HUB_PORT = 8792;
export const DEFAULT_SERVICE_USER = 'perimeter';

/** Строки ключ=значение → объект (остальные строки прочь). */
export function kvOf(text) {
  const kv = {};
  for (const line of String(text).split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0 && !/\s/.test(line.slice(0, i))) kv[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return kv;
}

/** Вывод `perimeter-v2 status` → статус для UI (установлен). */
export function parseStatusV2(text) {
  const kv = kvOf(text);
  const domain = kv.domain ?? '';
  return {
    installed: true,
    mode: kv.mode === 'user' ? 'user' : 'system',
    sshUser: kv.ssh_user ?? '',
    serviceUser: kv.svc_user ?? '',
    base: kv.base ?? '',
    systemd: kv.systemd === 'yes',
    units: { host: kv.unit_perimeter_v2_host === 'yes' || kv['unit_perimeter-v2-host'] === 'yes', hub: kv['unit_perimeter-v2-hub'] === 'yes', proxy: kv['unit_perimeter-v2-proxy'] === 'yes' },
    active: { host: kv.active_host ?? '', hub: kv.active_hub ?? '', proxy: kv.active_proxy ?? '' },
    current: kv.current ?? '',
    previous: kv.previous ?? '',
    domain,
    url: domain ? `https://${domain}` : '',
    autoupdate: kv.autoupdate === 'on',
    running: kv.running ?? '',
    busy: Number(kv.busy) || 0,
  };
}

/** `perimeter-v2 devices --json` → список устройств. */
export function parseDevices(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.startsWith('device=')) continue;
    try { out.push(JSON.parse(line.slice(7))); } catch { /* битая строка — мимо */ }
  }
  return out;
}

/** `perimeter-v2 uninstall-plan` → что уйдёт. */
export function parseUninstallPlanV2(text) {
  const kv = kvOf(text);
  const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return {
    base: kv.base ?? '',
    size: kv.size ?? '',
    sessions: kv.sessions === '1',
    feeds: Number(kv.feeds) || 0,
    devices: kv.devices === '1',
    units: { host: kv['unit_perimeter-v2-host'] === 'yes', hub: kv['unit_perimeter-v2-hub'] === 'yes', proxy: kv['unit_perimeter-v2-proxy'] === 'yes' },
    busy: Number(kv.busy) || 0,
    always: lines.find((l) => l.startsWith('always='))?.slice(7) ?? '',
    optional: lines.find((l) => l.startsWith('optional='))?.slice(9) ?? '',
  };
}

/** Домен или пусто: без схемы, без пути, без пробелов; порт оставляем (стенд). */
export function cleanDomain(s) {
  const d = String(s ?? '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
  if (!d || /\s/.test(d)) return '';
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(d)) return '';
  return d;
}

/** Автоматический публичный адрес без покупки домена: <имя>.<адрес>.sslip.io — резолвится в адрес сервера, Let's Encrypt выпускает. */
export function sslipDomain(host, rand = () => randomBytes(3).toString('hex')) {
  const h = String(host ?? '').trim().toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(h)) return '';
  return `${rand()}.${h}.sslip.io`;
}

/** Сценарий: выполнить команду shim'а perimeter-v2 (под root — из домашней папки пользователя службы, иначе — свою). */
export function shimScript(svc) {
  return `d="$HOME/.perimeter-v2"; if [ "$(id -u)" = 0 ]; then d="/home/${String(svc).replace(/[^a-z0-9_-]/g, '')}/.perimeter-v2"; fi; if [ ! -x "$d/bin/perimeter-v2" ]; then echo "ОШИБКА: Perimeter v2 на сервере не установлен"; exit 3; fi; exec "$d/bin/perimeter-v2" "$@"`;
}

/** Скрипт-зонд: под кем окажемся и что стоит. */
export function probeScript(svc) {
  return `echo "uid=$(id -u)"\nif [ "$(id -u)" != 0 ] && sudo -n true 2>/dev/null; then echo "sudo=yes"; else echo "sudo=no"; fi\n${shimScript(svc)} status\n`;
}

/** Сценарий с этой машины выполнить на сервере: через stdin во временный файл (дочерние команды stdin не съедят). */
export function runScript(c, script, args, opts = {}) {
  const cmd = `sh -c 'f=$(mktemp) || exit 1; cat >"$f"; sh "$f" "$@"; rc=$?; rm -f "$f"; exit $rc' sh ${args.map(shq).join(' ')}`;
  return sshExec(c, cmd, { ...opts, stdin: script });
}

/** Ссылка на пульт из туннеля: ws://127.0.0.1:<порт>. */
export function tunnelUrl(conn) {
  return `ws://127.0.0.1:${conn.remotePort && conn.localPort ? conn.localPort : conn.localPort ?? 0}`;
}

export class V2ServerInstaller {
  /** @param connect (conn) => Promise<ssh2.Client> — подменяется в тестах */
  constructor({ connect = sshConnect, installUrl = INSTALL_URL } = {}) {
    this.connect = connect;
    this.installUrl = installUrl;
    /** id подключений, где идёт установка/откат */
    this.busy = new Set();
  }

  async withSsh(conn, fn) {
    const c = await this.connect(conn);
    try { return await fn(c); } finally { try { c.end(); } catch { /* уже закрыто */ } }
  }

  svcOf(conn) {
    return (typeof conn.serviceUser === 'string' && conn.serviceUser.trim()) || DEFAULT_SERVICE_USER;
  }

  /** Режим, в котором окажемся на сервере: root | sudo | user — и статус v2. → { ok, access, installed?, ...статус } */
  async status(conn) {
    try {
      const svc = this.svcOf(conn);
      const r = await this.withSsh(conn, (c) => runScript(c, probeScript(svc), []));
      const uid = r.lines.find((l) => l.startsWith('uid='))?.slice(4);
      const sudo = r.lines.includes('sudo=yes');
      const access = uid === '0' ? 'root' : sudo ? 'sudo' : 'user';
      if (r.code === 3) return { ok: true, installed: false, access, serviceUser: svc, installing: this.busy.has(conn.id) };
      if (r.code !== 0) return { ok: false, access, message: resultMessage(r.lines, false) };
      return { ok: true, access, serviceUser: svc, installing: this.busy.has(conn.id), ...parseStatusV2(r.lines.join('\n')) };
    } catch (e) {
      return { ok: false, message: String(e?.message ?? e) };
    }
  }

  /** Shim-команда в режиме доступа: root — как есть, sudo — через sudo -n, user — своя. Аргументы — через "$@" (свой "$0"). */
  shimCommand(access, svc, args) {
    const cmd = `sh -c ${shq(shimScript(svc))} sh ${args.map(shq).join(' ')}`;
    return access === 'sudo' ? `sudo -n ${cmd}` : cmd;
  }

  /**
   * Поставить (или обновить / включить публичный доступ): одна команда установщика. domain — пусто: только ssh;
   * envText — окружение аккаунта Claude (уходит в data/account.env, 0600). onLine — ход. → { ok, message }
   */
  async install(conn, { domain = '', envText } = {}, onLine) {
    if (this.busy.has(conn.id)) return { ok: false, message: 'установка на этот сервер уже идёт' };
    this.busy.add(conn.id);
    try {
      const st = await this.status(conn);
      if (!st.ok) return st;
      const access = st.access;
      // на сервере уже стоит v2 — под тем же пользователем службы, что и там (иначе рядом завелась бы вторая установка)
      const svc = st.installed && st.serviceUser ? st.serviceUser : this.svcOf(conn);
      const d = cleanDomain(domain);
      if (d && access === 'user') return { ok: false, message: 'без root порты 80/443 не открыть: войдите под root или дайте пользователю sudo — или пользуйтесь ssh-туннелем' };
      // флаги установщика — как есть, значения — в кавычках sh (домен, пользователь службы)
      const shArgs = ['--auto-update', ...(d ? ['--domain', shq(d)] : []), ...(access !== 'user' ? ['--user', shq(svc)] : [])].join(' ');
      return await this.withSsh(conn, async (c) => {
        let envFile = '';
        try {
          if (typeof envText === 'string' && envText.trim() !== '') {
            const w = await sshExec(c, 'umask 077; f=$(mktemp /tmp/perimeter-account.XXXXXX) || exit 1; cat >"$f"; echo "$f"', { stdin: `${envText.trimEnd()}\n` });
            envFile = w.lines[w.lines.length - 1]?.trim() ?? '';
            if (w.code !== 0 || !envFile.startsWith('/tmp/perimeter-account.')) throw new Error(`не получилось передать окружение аккаунта: ${w.lines.join(' ')}`);
          }
          const full = `curl -fsSL ${this.installUrl} | sh -s -- ${shArgs}${envFile ? ` --env-file ${shq(envFile)}` : ''}`;
          const cmd = access === 'sudo' ? `sudo -n sh -c ${shq(full)}` : `sh -c ${shq(full)}`;
          onLine?.(d ? `публичный адрес: https://${d}` : 'без домена: вход по ssh-туннелю');
          const r = await sshExec(c, cmd, { onLine });
          const ok = r.code === 0;
          return { ok, message: resultMessage(r.lines, ok), domain: d, access };
        } finally {
          if (envFile) await sshExec(c, `rm -f ${shq(envFile)}`).catch(() => undefined);
        }
      });
    } catch (e) {
      return { ok: false, message: String(e?.message ?? e) };
    } finally {
      this.busy.delete(conn.id);
    }
  }

  /** Список устройств (после спаривания). → { ok, devices } */
  async devices(conn) {
    try {
      const st = await this.status(conn);
      if (!st.ok || !st.installed) return { ok: false, message: st.message ?? 'Perimeter v2 на сервере не установлен' };
      const r = await this.withSsh(conn, (c) => runScript(c, this.shimCommand(st.access, this.svcOf(conn), ['devices', '--json']), []));
      if (r.code !== 0) return { ok: false, message: resultMessage(r.lines, false) };
      return { ok: true, devices: parseDevices(r.lines.join('\n')) };
    } catch (e) {
      return { ok: false, message: String(e?.message ?? e) };
    }
  }

  /** Отозвать устройство (соединения закрываются сразу). → { ok, message } */
  async revoke(conn, deviceId) {
    const id = String(deviceId ?? '').trim();
    if (!/^[0-9a-f]{8,64}$/i.test(id)) return { ok: false, message: 'неизвестное устройство' };
    try {
      const st = await this.status(conn);
      if (!st.ok || !st.installed) return { ok: false, message: st.message ?? 'Perimeter v2 на сервере не установлен' };
      const r = await this.withSsh(conn, (c) => runScript(c, this.shimCommand(st.access, this.svcOf(conn), ['revoke', id]), []));
      const ok = r.code === 0;
      return { ok, message: resultMessage(r.lines, ok) };
    } catch (e) {
      return { ok: false, message: String(e?.message ?? e) };
    }
  }

  /**
   * Спаривание с сервера (ssh и есть доверие): запускает `pair --json <имя>`; события — в onEvent:
   * { type: 'ticket', url, code } → { type: 'joined', name, platform } → { type: 'done', ok, message } | { type: 'failed', message }.
   * → { ok, handle, done } | { ok: false, message }: handle.confirm() — «y» (код сверили), handle.cancel() — «n»,
   * handle.close() — оборвать; done — обещание итога { ok, message, origin }.
   */
  async pair(conn, { name, onEvent } = {}) {
    const deviceName = String(name ?? '').trim() || 'Телефон';
    try {
      const st = await this.status(conn);
      if (!st.ok) return st;
      if (!st.installed) return { ok: false, message: 'Perimeter v2 на сервере не установлен' };
      if (!st.domain) return { ok: false, message: 'без публичного адреса телефону некуда зайти: сначала «Публичный доступ»' };
      const c = await this.connect(conn);
      const kv = {};
      const handle = {
        stream: null, pending: '', closed: false,
        confirm: () => write('y\n'),
        cancel: () => write('n\n'),
        close: () => { try { handle.stream?.close(); } catch { /* уже */ } try { c.end(); } catch { /* уже */ } },
      };
      const write = (s) => { if (handle.closed) return false; if (handle.stream) { handle.stream.write(s); return true; } handle.pending += s; return true; };
      const emit = (ev) => { try { onEvent?.(ev); } catch { /* окно могло закрыться */ } };
      const done = new Promise((resolve) => {
        c.exec(this.shimCommand(st.access, this.svcOf(conn), ['pair', '--json', deviceName]), (err, stream) => {
          if (err) { handle.closed = true; const message = String(err?.message ?? err); emit({ type: 'failed', message }); resolve({ ok: false, message }); return; }
          let buf = '';
          stream.on('data', (d) => {
            buf += String(d);
            const parts = buf.split(/\r?\n/);
            buf = parts.pop() ?? '';
            for (const l of parts) {
              const i = l.indexOf('=');
              if (i <= 0) continue;
              const k = l.slice(0, i);
              const v = l.slice(i + 1);
              kv[k] = v;
              if (k === 'pair.url') emit({ type: 'ticket', url: v, code: kv['pair.code'] ?? '' });
              else if (k === 'pair.code') emit({ type: 'ticket', url: kv['pair.url'] ?? '', code: v });
              else if (k === 'pair.joined' || k === 'pair.platform') emit({ type: 'joined', name: kv['pair.joined'] ?? '', platform: kv['pair.platform'] ?? '' });
              else if (k === 'error') emit({ type: 'failed', message: v });
            }
          });
          stream.stderr?.on('data', (d) => emit({ type: 'log', line: String(d).trimEnd() }));
          stream.on('close', (code) => {
            handle.closed = true;
            try { c.end(); } catch { /* уже */ }
            const ok = kv['pair.done'] === 'ok';
            const message = ok ? `Спарено: ${kv['pair.joined'] ?? deviceName}` : (kv['error'] ? String(kv['error']).replace(/^\w+:\s*/, '') : kv['pair.done'] === 'cancelled' ? 'Отменено — устройство в реестр не внесено' : `pair завершился с кодом ${code}`);
            emit({ type: 'done', ok, message });
            resolve({ ok, message, origin: kv['pair.origin'] ?? '' });
          });
          handle.stream = stream;
          if (handle.pending) { stream.write(handle.pending); handle.pending = ''; }
        });
      });
      return { ok: true, handle, done };
    } catch (e) {
      return { ok: false, message: String(e?.message ?? e) };
    }
  }

  /** Что уйдёт с сервера (только читает). → { ok, ...план } */
  async uninstallPlan(conn) {
    try {
      const st = await this.status(conn);
      if (!st.ok || !st.installed) return { ok: false, message: st.message ?? 'Perimeter v2 на сервере не установлен' };
      const r = await this.withSsh(conn, (c) => runScript(c, this.shimCommand(st.access, this.svcOf(conn), ['uninstall-plan']), []));
      if (r.code !== 0) return { ok: false, message: resultMessage(r.lines, false) };
      return { ok: true, ...parseUninstallPlanV2(r.lines.join('\n')) };
    } catch (e) {
      return { ok: false, message: String(e?.message ?? e) };
    }
  }

  /** Убрать Perimeter v2 с сервера. keepData — оставить данные (сессии, реестр устройств). → { ok, message } */
  async uninstall(conn, { keepData = false } = {}, onLine) {
    if (this.busy.has(conn.id)) return { ok: false, message: 'на этом сервере уже идёт установка' };
    this.busy.add(conn.id);
    try {
      const st = await this.status(conn);
      if (!st.ok || !st.installed) return { ok: false, message: st.message ?? 'Perimeter v2 на сервере не установлен' };
      const r = await this.withSsh(conn, (c) => runScript(c, this.shimCommand(st.access, this.svcOf(conn), ['uninstall', keepData ? '1' : '0', '0']), [], { onLine }));
      const ok = r.code === 0;
      return { ok, message: resultMessage(r.lines, ok) };
    } catch (e) {
      return { ok: false, message: String(e?.message ?? e) };
    } finally {
      this.busy.delete(conn.id);
    }
  }
}
