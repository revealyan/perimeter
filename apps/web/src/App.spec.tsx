// Заглушка на случай ошибки отрисовки: слова и кнопка перезагрузки на месте (саму границу проверяет React —
// и разово стен: временный throw в компоненте → заглушка вместо белого листа).
import { renderToString } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Crashed } from './App';

it('заглушка говорит, что случилось, и перезагружает', () => {
  const html = renderToString(<Crashed />);
  expect(html).toContain('Пульт не отрисовался');
  expect(html).toContain('Сессии на сервере не пострадали');
  expect(html).toMatch(/<button[^>]*>Перезагрузить<\/button>/);
  expect(html).toContain('role="alert"');
});
