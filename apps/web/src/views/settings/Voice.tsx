// Настройки → «Голос»: диктовка и голосовые сообщения (кадр 16 дизайн-системы — пример, как встаёт новая секция).
import type { Settings } from '../../data/types';
import { useConsole } from '../../app/Console';
import { Btn, PageHead, Rule, SecHead, Seg, Select, SetRow, Switch, Tiles } from '../../components/primitives';

const MODEL: Array<[string, string]> = [['Whisper large-v3 · 2,4 ГБ', 'Whisper large-v3 · 2,4 ГБ'], ['Whisper medium · 1,5 ГБ', 'Whisper medium · 1,5 ГБ'], ['Whisper small · 460 МБ', 'Whisper small · 460 МБ']];
const LANG: Array<[string, string]> = [['Авто · русский и английский', 'Авто · русский и английский'], ['Только русский', 'Только русский'], ['English only', 'English only']];
const KEY: Array<[string, string]> = [['⌥ Option', '⌥ Option'], ['⌃ Control', '⌃ Control'], ['Fn', 'Fn']];

export function Voice() {
  const c = useConsole();
  const s = c.settings;
  return (
    <section className="page" style={{ paddingBottom: 14 }}>
      <PageHead title="Голос" sub="Диктовка и голосовые сообщения: чем распознаётся речь и где живут записи"><Btn icon="mic" onClick={() => c.showToast('Микрофон в порядке — одна секунда записи распознана')}>Проверить микрофон</Btn></PageHead>
      <Tiles items={[['2,4', 'ГБ · модель', 'Whisper large-v3 · скачана сюда'], ['0,9', 'с · фраза', 'медиана на 20 слов'], ['12', 'Голосовых за неделю', 'все расшифрованы'], ['3', 'Диктовки', 'с клавиши ⌥ Option']]} />
      <SecHead>Распознавание</SecHead>
      <SetRow title="Модель" sub="Скачивается один раз; на слабой машине — medium"><Select value={s.voiceModel} options={MODEL} onChange={(v) => c.setSetting('voiceModel', v)} width={340} /></SetRow>
      <SetRow title="Язык" sub="Автоматом — по первой фразе"><Select value={s.voiceLang} options={LANG} onChange={(v) => c.setSetting('voiceLang', v)} width={340} /></SetRow>
      <SetRow title="Распознавать только здесь" sub="Аудио не покидает этот компьютер"><Switch on={s.voiceLocalOnly} onChange={(v) => c.setSetting('voiceLocalOnly', v)} label="Распознавать только здесь" /></SetRow>
      <SecHead>Ввод</SecHead>
      <SetRow title="Клавиша диктовки" sub="Нажать и держать — в композере"><Select value={s.voiceKey} options={KEY} onChange={(v) => c.setSetting('voiceKey', v)} width={220} /></SetRow>
      <SetRow title="Голосовые сообщения" sub="Кружок справа от композера; субтитры приходят текстом">
        <Seg ariaLabel="Голосовые сообщения" options={[['off', 'Выключены'], ['here', 'Только здесь'], ['everywhere', 'Везде']] as Array<[Settings['voiceMessages'], string]>} value={s.voiceMessages} onChange={(v) => c.setSetting('voiceMessages', v)} />
      </SetRow>
      <SecHead>Что едет между средами</SecHead>
      <Rule ok={false} title="Никогда" sub="аудио, модель и личный словарь — у каждой среды свои" />
      <Rule ok title="Едет само" sub="расшифровка — обычным сообщением ленты" />
    </section>
  );
}
