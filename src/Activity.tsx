import { useEffect, useRef, useState } from 'react';
import { timeOf, type ActivityRecord } from './api';

type Filter = 'all' | ActivityRecord['kind'] | 'user';
const filters: { key: Filter; label: string }[] = [
  { key: 'all', label: 'Все' }, { key: 'command', label: 'Команды' },
  { key: 'file', label: 'Файлы' }, { key: 'plugin', label: 'Плагины' }, { key: 'user', label: 'Мои' },
];
const labels = { command: 'Команда', file: 'Файлы', plugin: 'Плагин', tool: 'Инструмент' };
const icons = { command: '>_', file: '▤', plugin: '◇', tool: '◎' };
const states = { running: 'В работе', completed: 'Завершено', failed: 'Ошибка', submitted: 'Отправлено в терминал' };
const operations: Record<string, string> = {
  add: 'Добавлен', update: 'Изменён', delete: 'Удалён', read: 'Прочитан',
  list_files: 'Просмотр папки', search: 'Поиск',
  write: 'Запись командой',
};

export function ActivityFeed({ activities, running, onSelect }: {
  activities: ActivityRecord[]; running: boolean; onSelect: (id: string) => void;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const rows = activities.filter(a => filter === 'all' || (filter === 'user' ? a.source === 'user' : a.kind === filter)).slice().reverse();
  return <aside className="activity-panel">
    <div className="activity-head"><div><div className="eyebrow"><b /> LIVE FEED</div><h2>Действия Codex</h2></div>
      <span className={'state' + (running ? ' running' : '')}>{running ? 'В работе' : 'Ожидание'}</span>
    </div>
    <div className="activity-filters" aria-label="Фильтр действий">
      {filters.map(f => <button key={f.key} className={filter === f.key ? 'active' : ''} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>{f.label}</button>)}
    </div>
    <div className="feed" id="feed" tabIndex={0}>
      {!rows.length && <div className="empty">Действий в этой категории пока нет.</div>}
      {rows.map(a => <button type="button" className={'event event-button ' + a.kind} key={a.id} onClick={() => onSelect(a.id)}>
        <span className="event-top"><span className="event-icon">{icons[a.kind]}</span>
          <span>{labels[a.kind]}</span><span className="event-source">{a.source === 'user' ? 'Вы' : 'Codex'}</span>
          <span>{timeOf(a.time)}</span></span>
        <span className="event-title">{a.title}</span>
        <span className={'event-meta ' + a.state}>{states[a.state]} · Подробнее ›</span>
      </button>)}
    </div>
    <div className="feed-footer"><span className="tiny-dot" /> Нажмите на действие для деталей</div>
  </aside>;
}

function Diff({ text }: { text: string }) {
  return <pre className="diff">{text.split('\n').map((line, i) => {
    const kind = line.startsWith('@@') ? 'hunk' : line.startsWith('+') && !line.startsWith('+++') ? 'added' :
      line.startsWith('-') && !line.startsWith('---') ? 'removed' : '';
    return <span key={i} className={kind}>{line || ' '}</span>;
  })}</pre>;
}
export function ActivityInspector({ record: a, onClose, onOpenFile, onTerminal }: {
  record: ActivityRecord; onClose: () => void; onOpenFile: (path: string) => void; onTerminal: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current;
    d?.showModal();
    return () => { d?.close(); };
  }, []);
  return <dialog ref={dialog} className="inspector" onCancel={onClose} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="inspector-head"><div><div className="eyebrow"><b /> ДЕТАЛИ ДЕЙСТВИЯ</div>
      <h2>{labels[a.kind]}</h2></div><button className="close-inspector" onClick={onClose} aria-label="Закрыть">×</button></div>
    <div className="inspector-body">
      <div className="inspector-meta"><span>{a.source === 'user' ? 'Вы' : 'Codex'}</span><span>{timeOf(a.time)}</span>
        <span className={'event-meta ' + a.state}>{states[a.state]}</span></div>
      {a.kind === 'command' && <>
        <section><h3>Команда</h3><pre>{a.command || a.title}</pre>
          {a.cwd && <p className="exit-code">Каталог · {a.cwd}</p>}
          {a.exitCode != null && <p className="exit-code">Код выхода · {a.exitCode}</p>}</section>
        {a.output && <section><h3>Вывод</h3><pre>{a.output}</pre></section>}
        {a.source === 'user' && <button className="file-action" onClick={onTerminal}>Открыть терминал ↗</button>}
      </>}
      {a.kind === 'plugin' && <>
        <section><h3>Плагин</h3><div className="plugin-name">{a.plugin || 'MCP'} / {a.tool || a.title}</div></section>
        {a.arguments && <section><h3>Аргументы</h3><pre>{a.arguments}</pre></section>}
        {a.output && <section><h3>Результат</h3><pre>{a.output}</pre></section>}
      </>}
      {a.kind === 'tool' && <section><h3>Инструмент</h3><pre>{a.tool || a.title}</pre></section>}
      {!!a.files?.length && <section><h3>{a.kind === 'file' ? 'Изменения файлов' : 'Пути команды'}</h3>
        {a.files.map((f, i) => <div className="file-change" key={f.path + i}>
          <div className="file-change-head"><div><span className="operation">{operations[f.operation] || f.operation}</span><code>{f.relativePath || f.path}</code></div>
            {f.relativePath && ['add', 'update', 'read', 'write'].includes(f.operation) &&
              <button className="file-action" onClick={() => onOpenFile(f.relativePath!)}>Открыть ↗</button>}</div>
          {f.diff && <Diff text={f.diff} />}
        </div>)}
      </section>}
      {a.kind === 'file' && !a.files?.length && <p className="empty">Подробности изменения ещё не записаны.</p>}
      {a.output && a.kind === 'file' && <section><h3>Вывод</h3><pre>{a.output}</pre></section>}
    </div>
  </dialog>;
}
