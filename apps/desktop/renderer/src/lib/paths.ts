// Пути к одному виду (сессии Claude Code вне Perimeter, заводимые в проект своей папки): клиент — не сервер,
// пути бывают и Windows, и POSIX; сравниваем без регистра там, где файловая система без регистра.

/** Слэши «/», без концевого; путь с буквой диска — в нижнем регистре. */
export function normPath(p: string): string {
  let s = p.trim().replace(/\\/g, '/');
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return /^[a-z]:/i.test(s) ? s.toLowerCase() : s;
}

/** child — внутри parent (или тот же путь). */
export function pathInside(child: string, parent: string): boolean {
  const c = normPath(child);
  const p = normPath(parent);
  return c === p || c.startsWith(`${p}/`);
}

/** Последняя папка пути — с исходным регистром (имя нового проекта); пусто — «проект». */
export function pathBase(p: string): string {
  const parts = p.trim().replace(/[\\/]+$/, '').split(/[\\/]/).filter((x) => x !== '');
  const last = parts.at(-1);
  return last !== undefined && last.trim() !== '' ? last.trim() : 'проект';
}
