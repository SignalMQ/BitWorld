import { timeOf, type TokenUsage } from './api';

const format = (n: number | null | undefined) => n == null ? '—' : new Intl.NumberFormat('ru-RU').format(n);
function compact(n: number | null | undefined) {
  return n == null ? '—' : new Intl.NumberFormat('ru-RU', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}
export function TokenMeter({ usage }: { usage?: TokenUsage | null }) {
  const used = usage?.last.total_tokens;
  const capacity = usage?.contextWindow;
  const percent = used != null && capacity ? Math.min(100, used / capacity * 100) : null;
  return <details className="token-meter">
    <summary title="Показатели токенов Codex">
      <span className="token-icon">◈</span>
      <span className="token-copy"><span>Контекст</span><strong>{percent === null ? '—' : '≈ ' + Math.round(percent) + '%'}</strong></span>
      <span className="token-track"><span style={{ width: (percent ?? 0) + '%' }} /></span>
    </summary>
    <div className="token-popover">
      <h3>Использование токенов</h3>
      {!usage ? <p>Codex ещё не передал статистику.</p> : <>
        <div className="token-row"><span>Последний запрос</span><b>{format(used)}</b></div>
        <div className="token-row"><span>Окно контекста</span><b>{format(capacity)}</b></div>
        <div className="token-divider" />
        <div className="token-row"><span>Всего за сеанс</span><b>{format(usage.total.total_tokens)}</b></div>
        <div className="token-row"><span>Входные</span><b>{format(usage.total.input_tokens)}</b></div>
        <div className="token-row"><span>Из них кэш</span><b>{format(usage.total.cached_input_tokens)}</b></div>
        <div className="token-row"><span>Выходные</span><b>{format(usage.total.output_tokens)}</b></div>
        <div className="token-row"><span>Из них рассуждения</span><b>{format(usage.total.reasoning_output_tokens)}</b></div>
        <p>Контекст оценён по последнему запросу. Обновлено {timeOf(usage.time)}.</p>
      </>}
    </div>
    <span className="sr-only">Последний запрос {compact(used)} из {compact(capacity)}</span>
  </details>;
}
