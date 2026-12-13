// Релизный канал v2 (теги v2.0.0-pre…, GitHub Releases): какой релиз новее, как звать архив, как сверить контрольные
// суммы. Чистые функции — и обновление с сервера (packages/hub/scripts/update-main.ts), и сборка релиза ими живут.
import { createHash } from 'node:crypto';
/** Релиз GitHub — только те поля, которые нужны здесь. */
export interface ReleaseRef {
  tag_name: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string;
  assets: Array<{ name: string; size?: number; browser_download_url: string; digest?: string | null }>;
}

export const RELEASE_REPO = 'revealyan/perimeter';
export const RELEASE_API = `https://api.github.com/repos/${RELEASE_REPO}/releases?per_page=30`;

/** Имя архива релиза под платформу сервера (у релиза один архив — linux-x64; arm64 пока не собирается). */
export function assetName(version: string, arch = 'x64'): string {
  return `perimeter-v2-${version}-linux-${arch}.tar.gz`;
}

/** Тег канала v2 → версия без «v»; не тег канала — null. */
export function versionOfTag(tag: string): string | null {
  const m = /^v(2\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(tag);
  return m ? m[1]! : null;
}

/** Версия → сравнимые части: [major, minor, patch, стабил?, [числа пре-релиза]]; дев-сборка старше всего. */
export function versionParts(v: string): number[] {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(v);
  if (!m) return [0, 0, 0, -1];
  const pre = m[4];
  if (pre === undefined) return [Number(m[1]), Number(m[2]), Number(m[3]), 1];
  if (pre.startsWith('dev')) return [Number(m[1]), Number(m[2]), Number(m[3]), -1];
  const nums = /^pre\.(\d+)$/.exec(pre);
  if (!nums) return [Number(m[1]), Number(m[2]), Number(m[3]), 0];
  return [Number(m[1]), Number(m[2]), Number(m[3]), 0, Number(nums[1])];
}

/** −1, 0, 1: a старше b, равны, новее. */
export function compareVersions(a: string, b: string): number {
  const pa = versionParts(a);
  const pb = versionParts(b);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const x = pa[i] ?? (i === 4 ? -1 : 0);
    const y = pb[i] ?? (i === 4 ? -1 : 0);
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * Новейший релиз канала, новее текущей версии, с архивом под платформу: черновики не считаются, пре-релизы —
 * считаются (канал и есть пре-релизы). Явный тег — взять его, даже если он не новее (откат/повтор).
 */
export function pickRelease(releases: ReleaseRef[], current: string, o: { arch?: string; tag?: string } = {}): { tag: string; version: string; asset: string; url: string; checksumsUrl: string } | null {
  const cands = releases
    .filter((r) => !r.draft && versionOfTag(r.tag_name) !== null)
    .map((r) => ({ r, version: versionOfTag(r.tag_name)! }))
    .filter(({ r, version }) => (o.tag ? r.tag_name === o.tag : compareVersions(version, current) > 0))
    .sort((a, b) => compareVersions(b.version, a.version));
  for (const { r, version } of cands) {
    const asset = r.assets.find((a) => a.name === assetName(version, o.arch));
    const sums = r.assets.find((a) => a.name === 'SHA256SUMS');
    if (asset && sums) return { tag: r.tag_name, version, asset: asset.name, url: asset.browser_download_url, checksumsUrl: sums.browser_download_url };
  }
  return null;
}

/** «<sha256>  <имя файла>» по строкам → имя → сумма (формат sha256sum). */
export function parseChecksums(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split('\n')) {
    const m = /^([a-f0-9]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (m) out.set(m[2]!, m[1]!);
  }
  return out;
}

/** sha-256 Hex содержимого — чем сверяем архив с SHA256SUMS. */
export function sha256Hex(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Сверка скачанного с контрольной суммой из SHA256SUMS: обе стороны — Hex sha-256. */
export function checksumMatches(data: Uint8Array, expected: string | undefined): boolean {
  return typeof expected === 'string' && /^[a-f0-9]{64}$/.test(expected) && sha256Hex(data) === expected;
}
