// Обновление v2 с релизного канала (теги v2.0.0-pre…, GitHub Releases): узнать новейший релиз, скачать архив и
// контрольные суммы, сверить, разложить в новую пустую папку — переключает и проверяет здоровье установщик
// (perimeter-v2-server.sh update → install из этой папки). Сам ничего не перезапускает.
//   node update.mjs [--tag <тег>] [--current <версия>] [--to <папка>] [--arch x64] [--json]
// Выход: 0 — папка с релизом напечатана; 10 — новее нет; 1 — ошибка. --json — строки «ключ=значение».
// PERIMETER_RELEASE_API — другой адрес списка релизов (стенд: локальный сервер с поддельными релизами).
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RELEASE_API, assetName, checksumMatches, parseChecksums, pickRelease, type ReleaseRef } from '@perimeter/hub';

const argv = process.argv.slice(2);
const value = (name: string): string | undefined => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const json = argv.includes('--json');
const out = (key: string, v: string): void => console.log(json ? `${key}=${v}` : v);
const die = (code: string, msg: string): never => { out('error', `${code}: ${msg}`); process.exit(1); };

async function get(url: string): Promise<ArrayBuffer> {
  const r = await fetch(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'perimeter-v2-update' }, redirect: 'follow', signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url.split('?')[0]}`);
  return r.arrayBuffer();
}

const arch = value('--arch') ?? 'x64';
const current = value('--current') ?? '';
const tag = value('--tag');
try {
  const releases = JSON.parse(new TextDecoder().decode(await get(process.env['PERIMETER_RELEASE_API'] ?? RELEASE_API))) as ReleaseRef[];
  const rel = pickRelease(releases, current, { arch, ...(tag ? { tag } : {}) });
  if (!rel) { out('update.up-to-date', current); process.exit(10); }
  const [archive, sumsText] = await Promise.all([get(rel.url), get(rel.checksumsUrl).then((b) => new TextDecoder().decode(b))]);
  const want = parseChecksums(sumsText).get(rel.asset);
  if (!checksumMatches(new Uint8Array(archive), want)) die('CHECKSUM', `sha-256 архива ${rel.asset} не сошлась с SHA256SUMS`);
  const to = value('--to') ?? join(process.cwd(), `.perimeter-v2-update-${rel.version}`);
  // архив — данные: распаковка системным tar в новую пустую папку, ничего из него не выполняется
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true, mode: 0o700 });
  const tgz = join(to, `.${rel.asset}`);
  writeFileSync(tgz, Buffer.from(archive), { mode: 0o600 });
  const untar = spawnSync('tar', ['-xzf', tgz, '-C', to], { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
  if (untar.status !== 0) die('TAR', `архив не распаковался: ${(untar.stderr ?? '').slice(0, 200)}`);
  rmSync(tgz);
  out('update.version', rel.version);
  out('update.tag', rel.tag);
  out('update.sha256', want!);
  out('update.dir', to);
} catch (e) {
  die('UPDATE', e instanceof Error ? e.message : String(e));
}
