// Бинарь Caddy для стенда (срез 2 «Доступ»: прокси, TLS, спаривание по QR) — официальный релиз, версия и контрольная
// сумма закреплены здесь. Кладётся в кэш стенда (~/.cache/tmp/perimeter-stand/caddy), в систему не ставится: продукт
// на серверы ставит установщик, а это — инструмент проверки. Архив сверяется дважды: sha-256 — с описанием актива
// релиза (GitHub), sha-512 — с подписанным файлом контрольных сумм релиза; оба значения закреплены здесь.
//   npx tsx apps/web/scripts/fetch-caddy.mts [--force]
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CADDY_VERSION = '2.11.9';
/** sha-256 архива caddy_<версия>_linux_amd64.tar.gz — digest актива в релизе GitHub (v2.11.9, 05.11.2026). */
const CADDY_SHA256 = '5b8cb7faf8726a2028ad96a66e54e6e81e8f361bc6175e5d22bbd997cc5177fb';
/** sha-512 того же архива — строка в подписанном caddy_<версия>_checksums.txt (файл отдаёт sha-512). */
const CADDY_SHA512 = '0e85544340290a16ce4bfb76fe7d65e9de1bf3a6e67f5ccfff30b30d27ea4c73e078077b7bf3e58ae60b6b12e44327705287059c775bca5782e8ee85ea7edd75';
export const CADDY_DIR = join(process.env['PERIMETER_STAND_CACHE'] ?? join(homedir(), '.cache/tmp/perimeter-stand'), 'caddy');
export const CADDY_BIN = join(CADDY_DIR, 'caddy');

/** Бинарь на месте. */
export function caddyReady(): boolean {
  return existsSync(CADDY_BIN);
}

/** Скачать, проверить сумму, положить; возвращает путь к бинарю. */
export async function fetchCaddy(log: (line: string) => void = console.log): Promise<string> {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error(`стенд с Caddy собран для linux/x64, здесь ${process.platform}/${process.arch}`);
  const name = `caddy_${CADDY_VERSION}_linux_amd64.tar.gz`;
  const base = `https://github.com/caddyserver/caddy/releases/download/v${CADDY_VERSION}`;
  const get = async (file: string): Promise<Buffer> => {
    const r = await fetch(`${base}/${file}`, { redirect: 'follow', signal: AbortSignal.timeout(180_000) });
    if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  };
  log(`[caddy] скачиваю v${CADDY_VERSION} в ${CADDY_DIR}`);
  const [archive, sums] = await Promise.all([get(name), get(`caddy_${CADDY_VERSION}_checksums.txt`)]);
  const sha256 = createHash('sha256').update(archive).digest('hex');
  const sha512 = createHash('sha512').update(archive).digest('hex');
  const listed = sums.toString('utf8').split('\n').find((l) => l.endsWith(name))?.split(/\s+/)[0];
  if (sha256 !== CADDY_SHA256) throw new Error(`sha-256 не сошлась с описанием актива: скачано ${sha256}, закреплено ${CADDY_SHA256}`);
  if (sha512 !== CADDY_SHA512 || listed !== sha512) throw new Error(`sha-512 не сошлась с файлом контрольных сумм: скачано ${sha512}, в релизе ${listed}, закреплено ${CADDY_SHA512}`);
  mkdirSync(CADDY_DIR, { recursive: true });
  const tmp = join(CADDY_DIR, 'download');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  try {
    // архив — данные: распаковка системным tar в пустую папку, ничего из него не выполняется
    writeFileSync(join(tmp, name), archive, { mode: 0o600 });
    const untar = spawnSync('tar', ['-xzf', join(tmp, name), '-C', tmp], { stdio: 'inherit' });
    if (untar.status !== 0) throw new Error('tar не распаковал архив Caddy');
    const bin = join(tmp, 'caddy');
    if (!existsSync(bin)) throw new Error('в архиве нет бинаря caddy');
    chmodSync(bin, 0o755);
    rmSync(CADDY_BIN, { force: true });
    renameSync(bin, CADDY_BIN);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  log(`[caddy] готов: ${CADDY_BIN} (sha-256 ${sha256.slice(0, 12)}…, sha-512 ${sha512.slice(0, 12)}…)`);
  return CADDY_BIN;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === `${process.argv[1]}`.replace(/^file:\/\//, '')) {
  const bin = caddyReady() && !process.argv.includes('--force') ? CADDY_BIN : await fetchCaddy();
  console.log(spawnSync(bin, ['version'], { encoding: 'utf8' }).stdout.trim());
}
