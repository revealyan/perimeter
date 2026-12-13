// Релизный канал v2: какой релиз новее, имя архива, контрольные суммы.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assetName, checksumMatches, compareVersions, parseChecksums, pickRelease, sha256Hex, versionOfTag, type ReleaseRef } from './release-update.js';

const rel = (tag: string, assets: string[] = ['SHA256SUMS'], extra: Partial<ReleaseRef> = {}): ReleaseRef => ({
  tag_name: tag,
  assets: assets.map((name) => ({ name, browser_download_url: `https://example.invalid/${tag}/${name}` })),
  ...extra,
});

describe('версии канала', () => {
  it('тег → версия; мимо канала — null', () => {
    expect(versionOfTag('v2.0.0-pre.1')).toBe('2.0.0-pre.1');
    expect(versionOfTag('v2.1.3')).toBe('2.1.3');
    expect(versionOfTag('v0.3.23')).toBeNull();
    expect(versionOfTag('v2.0.0-pre.1-rc')).toBe('2.0.0-pre.1-rc');
    expect(versionOfTag('release-2')).toBeNull();
  });
  it('порядок: дев-сборка старше пре-релиза, пре-релиз — по номеру, стабильный новее всех', () => {
    expect(compareVersions('2.0.0-pre.2', '2.0.0-pre.1')).toBe(1);
    expect(compareVersions('2.0.0-pre.10', '2.0.0-pre.9')).toBe(1);
    expect(compareVersions('2.0.0-dev.abec9acd', '2.0.0-pre.1')).toBe(-1);
    expect(compareVersions('2.0.0', '2.0.0-pre.99')).toBe(1);
    expect(compareVersions('2.1.0-pre.1', '2.0.99')).toBe(1);
    expect(compareVersions('2.0.0-pre.3', '2.0.0-pre.3')).toBe(0);
    expect(compareVersions('мусор', '2.0.0-dev.abec9acd')).toBe(-1);
  });
});

describe('какой релиз брать', () => {
  it('новейший пре-релиз с архивом и суммами; без архива — следующий; черновики не считаются', () => {
    const list = [
      rel('v2.0.0-pre.3', ['SHA256SUMS']),                                     // архива нет
      rel('v2.0.0-pre.5', ['SHA256SUMS', assetName('2.0.0-pre.5')]),
      rel('v2.0.0-pre.4', ['SHA256SUMS', assetName('2.0.0-pre.4')], { prerelease: true }),
      rel('v2.0.0-pre.9', ['SHA256SUMS', assetName('2.0.0-pre.9')], { draft: true }),
      rel('v0.3.24', ['SHA256SUMS', assetName('0.3.24')]),
    ];
    expect(pickRelease(list, '2.0.0-pre.4')?.version).toBe('2.0.0-pre.5');
    expect(pickRelease(list, '2.0.0-pre.4')?.asset).toBe('perimeter-v2-2.0.0-pre.5-linux-x64.tar.gz');
    expect(pickRelease(list, '2.0.0-pre.5')).toBeNull();
    expect(pickRelease(list, '2.0.0-pre.7')).toBeNull();
    expect(pickRelease(list, '2.0.0-dev.abec9acd')?.version).toBe('2.0.0-pre.5');
  });
  it('явный тег — даже не новее (откат, повтор); чужой тег канала или без архива — null', () => {
    const list = [rel('v2.0.0-pre.2', ['SHA256SUMS', assetName('2.0.0-pre.2')]), rel('v2.0.0-pre.4', ['SHA256SUMS', assetName('2.0.0-pre.4')])];
    expect(pickRelease(list, '2.0.0-pre.4', { tag: 'v2.0.0-pre.2' })?.version).toBe('2.0.0-pre.2');
    expect(pickRelease(list, '2.0.0-pre.1', { tag: 'v2.0.0-pre.3' })).toBeNull();
    expect(pickRelease(list, '2.0.0-pre.1', { tag: 'v0.3.24' })).toBeNull();
    expect(pickRelease([], '2.0.0-dev.x')).toBeNull();
  });
});

describe('контрольные суммы', () => {
  it('SHA256SUMS в формате sha256sum: имя → сумма; мусорные строки мимо', () => {
    const sums = parseChecksums('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  perimeter-v2-2.0.0-pre.1-linux-x64.tar.gz\n\nnot a line\n' + 'a'.repeat(64) + ' *SHA256SUMS\n');
    expect(sums.get('perimeter-v2-2.0.0-pre.1-linux-x64.tar.gz')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sums.get('SHA256SUMS')).toBe('a'.repeat(64));
    expect(sums.size).toBe(2);
  });
  it('сверка архива: пустой архив — известная сумма; битый архив, нет суммы, не hex — ложь', () => {
    const empty = new Uint8Array(0);
    const good = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
    expect(sha256Hex(empty)).toBe(good);
    expect(sha256Hex(new TextEncoder().encode('x'))).toBe(createHash('sha256').update('x').digest('hex'));
    expect(checksumMatches(empty, good)).toBe(true);
    expect(checksumMatches(new Uint8Array([1]), good)).toBe(false);
    expect(checksumMatches(empty, undefined)).toBe(false);
    expect(checksumMatches(empty, 'не hex')).toBe(false);
    expect(checksumMatches(empty, good.toUpperCase())).toBe(false);
  });
});
