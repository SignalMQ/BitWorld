import { useEffect, useRef, useState } from 'react';
import { errorMessage, json, timeOf, type PerceptionDetail, type PerceptionSummary } from './api';

type Filter = 'all' | PerceptionSummary['kind'];
const kinds: Record<PerceptionSummary['kind'], string> = {
  file: 'Файл', command: 'Команда', plugin: 'Плагин', image: 'Изображение', tool: 'Инструмент',
};
const icons: Record<PerceptionSummary['kind'], string> = {
  file: '▤', command: '>_', plugin: '◇', image: '▧', tool: '◎',
};
const filters: Filter[] = ['all', 'file', 'command', 'image', 'plugin', 'tool'];

function Diff({ text }: { text: string }) {
  return <pre className="perception-diff">{text.split('\n').map((line, i) =>
    <span key={i} className={line.startsWith('@@') ? 'diff-meta' : line.startsWith('+') ? 'diff-add' : line.startsWith('-') ? 'diff-remove' : ''}>{line || ' '}</span>)}</pre>;
}

function ImageResult({ url }: { url: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return <>
    <button className="result-image" onClick={() => dialog.current?.showModal()} title="Увеличить изображение">
      <img src={url} alt="Изображение из результата инструмента" />
    </button>
    <dialog ref={dialog} className="image-dialog" onClick={e => { if (e.target === e.currentTarget) dialog.current?.close(); }}>
      <button onClick={() => dialog.current?.close()} aria-label="Закрыть">×</button>
      <img src={url} alt="Увеличенный результат инструмента" />
    </dialog>
  </>;
}

function ResultContent({ detail }: { detail: PerceptionDetail }) {
  return <>
    <div className="result-context">
      {detail.activities.map((a, i) => <div key={i} className="result-action">
        <div className="result-label">{a.kind === 'command' ? 'Команда' : a.kind === 'file' ? 'Изменение файла' :
          a.kind === 'plugin' ? 'Плагин' : 'Вызов инструмента'}</div>
        {a.command ? <pre className="result-command"><span>$ </span>{a.command}</pre> :
          <strong>{a.plugin ? a.plugin + ' / ' + (a.tool || a.title) : a.title}</strong>}
        {a.cwd && <small>{a.cwd}</small>}
        {a.arguments && a.kind === 'plugin' && <details><summary>Аргументы</summary><pre>{a.arguments}</pre></details>}
        {a.files.map((f, j) => <div className="result-file" key={f.path + j}>
          <div className="result-label">{f.diff ? 'Изменения' : 'Путь из события'} · <code>{f.path}</code></div>
          {f.diff && <Diff text={f.diff} />}
        </div>)}
        {a.exitCode != null && <small>Код завершения · {a.exitCode}</small>}
      </div>)}
    </div>
    <div className="result-output">
      <div className="result-label">Записанный результат инструмента</div>
      {!detail.blocks.length && <p className="result-placeholder">{detail.state === 'running' ? 'Ожидание результата…' :
        detail.state === 'interrupted' ? 'Вызов прерван. Результат не записан.' : 'Текстовый результат отсутствует.'}</p>}
      {detail.blocks.map((b, i) => b.type === 'image' ? <ImageResult url={b.url} key={i} /> :
        <div className="result-text-block" key={i}><pre>{b.text}</pre>
          {b.truncated && <small>Результат сокращён до лимита просмотра.</small>}</div>)}
    </div>
  </>;
}

export function PerceptionWorkspace({ events, onWorld }: { events: PerceptionSummary[]; onWorld?: () => void }) {
  const [follow, setFollow] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [detail, setDetail] = useState<PerceptionDetail | null>(null);
  const [error, setError] = useState('');
  const result = useRef<HTMLDivElement>(null);
  const matches = events.filter(e => filter === 'all' || e.kind === filter);
  const current = follow ? matches.at(-1) : matches.find(e => e.id === selected) || matches.at(-1);
  const rows = matches.slice().reverse();
  useEffect(() => {
    if (!current) return;
    let alive = true;
    setError('');
    json<PerceptionDetail>('perception?id=' + encodeURIComponent(current.id))
      .then(d => { if (alive) setDetail(d); }).catch(e => { if (alive) setError(errorMessage(e)); });
    return () => { alive = false; };
  }, [current?.id, current?.version]);
  useEffect(() => { if (result.current) result.current.scrollTop = 0; }, [current?.id]);
  const visible = detail?.id === current?.id ? detail : null;
  return <>
    <section className="perception-screen">
      <header className="perception-head">
        <div><div className="eyebrow"><b /> ПОТОК CODEX</div><h1>Глазами агента</h1>
          <p>Записанные результаты инструментов</p></div>
        {onWorld && <button className="world-toggle" onClick={onWorld}>Карта мира ↗</button>}
      </header>
      <div className="result-frame">
        <div className="result-header"><span className="result-indicator" />
          <strong>{current ? kinds[current.kind] : 'Ожидание'}</strong>
          <span className="result-header-title">{current?.title || 'Нет результатов'}</span>
          {current && <time>{timeOf(current.time)}</time>}
        </div>
        <div className="result-scroll" ref={result} tabIndex={0} aria-label="Результат инструмента">
          {error ? <p className="result-placeholder" role="alert">{error}</p> : visible ? <ResultContent detail={visible} /> :
            <p className="result-placeholder">{current ? 'Загрузка результата…' : 'Здесь появятся результаты команд, файлов и плагинов.'}</p>}
        </div>
      </div>
      <div className="perception-foot">Данные из локального журнала · внутренние рассуждения не отображаются</div>
    </section>
    <aside className="perception-timeline">
      <div className="timeline-head"><div className="eyebrow"><b /> ИСТОРИЯ</div><h2>Наблюдения</h2>
        <button className={'follow-live' + (follow ? ' on' : '')} onClick={() => setFollow(!follow)} aria-pressed={follow}>
          <i /> {follow ? 'Следим за потоком' : 'История · включить поток'}</button>
      </div>
      <div className="timeline-filters" aria-label="Фильтр результатов">{filters.map(f =>
        <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>{f === 'all' ? 'Все' : kinds[f]}</button>)}</div>
      <div className="timeline-list">
        {!rows.length && <p className="result-placeholder">Событий пока нет.</p>}
        {rows.map(e => <button key={e.id} className={'timeline-item' + (current?.id === e.id ? ' selected' : '')}
          onClick={() => { setSelected(e.id); setFollow(false); }}>
          <span className="timeline-icon">{icons[e.kind]}</span><span><b>{kinds[e.kind]}</b><small>{e.title}</small></span>
          <time>{timeOf(e.time)}</time>
        </button>)}
      </div>
    </aside>
  </>;
}
