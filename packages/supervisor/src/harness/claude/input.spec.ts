// Реплика человека → вход Agent SDK: контракт SDKUserMessage, картинки, пустые data-URL (стори H0.1).
import { describe, expect, it } from 'vitest';
import { toSdkUserInput } from './input.js';

describe('toSdkUserInput', () => {
  it('текст: кадр пользователя по контракту SDKUserMessage (parent_tool_use_id: null — иначе Claude Code не подмешает реплику в идущий ход)', () => {
    expect(toSdkUserInput('привет')).toEqual({ type: 'user', message: { role: 'user', content: 'привет' }, parent_tool_use_id: null, session_id: '' });
    expect(toSdkUserInput('привет', [])).toEqual(toSdkUserInput('привет'));
    expect(toSdkUserInput('привет', undefined)).toEqual(toSdkUserInput('привет'));
  });

  it('текст с картинками: текст первым блоком, за ним — блоки image', () => {
    const m = toSdkUserInput('смотри', ['data:image/png;base64,iVBORw0KGgo=', 'data:image/jpeg;base64,/9j/4AAQ']);
    expect(m.message.content).toEqual([
      { type: 'text', text: 'смотри' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/4AAQ' } },
    ]);
  });

  it('полный data-URL → свой media_type; чистый base64 → image/png', () => {
    const m = toSdkUserInput('x', ['data:image/webp;base64,UklGRg==', 'iVBORw0KGgo=']);
    expect(m.message.content).toEqual([
      { type: 'text', text: 'x' },
      { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: 'UklGRg==' } },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
    ]);
  });

  it('пустая картинка (data URL без данных, с пробелами) отброшена; остались только пустые — просто текст', () => {
    expect(toSdkUserInput('x', ['data:image/png;base64,', 'data:image/png;base64,iVBORw0KGgo=']).message.content).toEqual([
      { type: 'text', text: 'x' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
    ]);
    expect(toSdkUserInput('x', ['data:image/png;base64,', 'data:image/png;base64,   ']).message.content).toBe('x');
  });
});
