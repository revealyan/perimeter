// Ошибка рендера в одном компоненте не должна гасить окно целиком: было — пустой экран без единого слова
// (30.11: вкладка «Контекст» без провайдера). Граница у корня: что сломалось, сессии живы, кнопка «Перезагрузить».
import { Component, type ErrorInfo, type ReactNode } from 'react';

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error | null } {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('perimeter: ошибка интерфейса', error, info.componentStack);
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="fatal" role="alert">
        <b>Интерфейс упал на ошибке</b>
        <p className="dim">Сессии на сервере работают дальше — сломалось только окно.</p>
        <pre className="mono">{String(error.message).slice(0, 400)}</pre>
        <button type="button" className="ui-btn primary" onClick={() => window.location.reload()}>Перезагрузить окно</button>
      </div>
    );
  }
}
