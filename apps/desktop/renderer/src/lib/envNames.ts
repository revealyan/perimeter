// Короткие имена сред для меток и фильтра «Все · velohost · xxl · ПК» (30.11: две среды «velohost» и «velohost-xxl»
// в фильтре выглядели как «velohost» и «velohost-…»). Общий префикс имён отбрасывается — остаётся различающая часть,
// как у веток git; длиннее 12 — с многоточием (в фильтре длинные ещё и режутся многоточием по ширине). Чистая функция.

const MAX = 12;

/** Короткие имена по списку id и полным именам: { velohost, velohost-xxl } → { velohost, xxl }. */
export function shortNames(full: Record<string, string>): Record<string, string> {
  const vals = Object.values(full);
  let prefix = '';
  if (vals.length > 1) {
    prefix = vals.reduce((a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return a.slice(0, i); }, vals[0]!);
    // префикс короче трёх символов ничего не экономит; префикс, равный всем именам, — не префикс различия
    if (prefix.length < 3 || vals.every((v) => v === prefix)) prefix = '';
  }
  const out: Record<string, string> = {};
  for (const [id, n] of Object.entries(full)) {
    // имя, совпадающее с префиксом целиком, оставляем: «velohost» рядом с «xxl»
    let s = n === prefix ? n : n.slice(prefix.length).replace(/^[\s\-_·.]+/, '');
    if (!s) s = n;
    out[id] = s.length > MAX ? `${s.slice(0, MAX - 1)}…` : s;
  }
  return out;
}
