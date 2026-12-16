// Живой режим, данных ещё нет: честная заглушка вместо подставного раздела.
export function LiveEmpty({ title, text }: { title: string; text: string }) {
  return (
    <div className="live-empty" role="status" aria-label={title}>
      <b>{title}</b>
      <span className="dim">{text}</span>
    </div>
  );
}
