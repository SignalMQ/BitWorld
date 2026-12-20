import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { errorMessage, json, token } from './api';

interface WindowLimit { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null }
interface Bucket { limitId: string | null; limitName: string | null; primary: WindowLimit | null; secondary: WindowLimit | null }
interface Limits { ordinaryUsageAllowed: boolean | null; rateLimits: Bucket | null; rateLimitsByLimitId: Record<string, Bucket> | null }
interface Model { model: string; displayName: string; description: string; hidden: boolean; defaultReasoningEffort: string;
  supportedReasoningEfforts: { reasoningEffort: string; description: string }[] }
interface Catalog { models: Model[]; defaultModel: string | null; defaultEffort: string | null }
interface Settings { model?: string | null; effort?: string | null }
interface Control { thread: string; workspace: string; settings: Settings }
interface Thread { id: string; name: string | null; preview: string; cwd: string; updatedAt: number; model: string | null; reasoningEffort: string | null }
interface Threads { threads: Thread[]; nextCursor: string | null }
interface Approval { id: string; method: string; params: { command?: string; cwd?: string; reason?: string; threadId?: string; itemId?: string };
  changes: { path: string; diff: string }[] }

function duration(minutes: number | null) {
  if (minutes == null) return 'Окно';
  if (minutes % 10080 === 0) return (minutes / 10080) + ' нед.';
  if (minutes % 60 === 0) return (minutes / 60) + ' ч';
  return minutes + ' мин';
}
function remaining(w: WindowLimit) { return Math.max(0, Math.min(100, 100 - w.usedPercent)); }
function resetTime(t: number | null) {
  return t == null ? 'Время сброса неизвестно' : 'Сброс ' + new Date(t * 1000).toLocaleString('ru-RU', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  });
}
export function LimitsMeter() {
  const [data, setData] = useState<Limits | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!token) return;
    let alive = true, busy = false;
    async function poll() {
      if (busy) return;
      busy = true;
      try { const d = await json<Limits>('limits'); if (alive) { setData(d); setError(''); } }
      catch (e) { if (alive) setError(errorMessage(e)); }
      finally { busy = false; }
    }
    void poll(); const timer = setInterval(poll, 60000);
    return () => { alive = false; clearInterval(timer); };
  }, [revision]);
  const buckets = data?.rateLimitsByLimitId && Object.keys(data.rateLimitsByLimitId).length
    ? Object.values(data.rateLimitsByLimitId) : data?.rateLimits ? [data.rateLimits] : [];
  const first = buckets[0]?.primary;
  return <details className="limits-meter">
    <summary><span className="limit-icon">◴</span><span><small>Лимиты</small><b>{first ? Math.round(remaining(first)) + '% осталось' : '—'}</b></span></summary>
    <div className="limits-popover">
      <h3>Лимиты Codex</h3>
      {error && <p role="status">{error}{data && ' · Показаны последние данные'}</p>}
      {!buckets.length && <p>Данные о лимитах пока недоступны.</p>}
      {data?.ordinaryUsageAllowed === false && <p>Обычное использование сейчас недоступно по данным Codex.</p>}
      {buckets.map((b, i) => <section key={b.limitId || i}>
        {b.limitName && <strong>{b.limitName}</strong>}
        {([b.primary, b.secondary].filter(Boolean) as WindowLimit[]).map((w, j) => <div className="limit-window" key={j}>
          <div><span>{duration(w.windowDurationMins)}</span><b>{Math.round(remaining(w))}% осталось</b></div>
          <div className="limit-track"><i style={{ width: remaining(w) + '%' }} /></div><small>{resetTime(w.resetsAt)}</small>
        </div>)}
      </section>)}
      <button className="file-action" onClick={() => setRevision(n => n + 1)}>Обновить</button>
    </div>
  </details>;
}

export function ControlPanel({ onClose, onChanged, notify }: { onClose: () => void; onChanged: () => void; notify: (s: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [control, setControl] = useState<Control | null>(null);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [folder, setFolder] = useState('');
  const [search, setSearch] = useState('');
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [threadId, setThreadId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const c = await json<Control>('control');
    setControl(c); setFolder(c.workspace);
    const page = await json<Threads>('threads');
    setThreads(page.threads); setCursor(page.nextCursor);
  }, []);
  useEffect(() => {
    const d = dialog.current; d?.showModal();
    void load().catch(e => setError(errorMessage(e)));
    return () => d?.close();
  }, [load]);
  const current = threads.find(t => t.id === control?.thread);
  const workspaces = [...new Set([control?.workspace || '', ...threads.map(t => t.cwd)].filter(Boolean))];
  async function action(fn: () => Promise<void>) {
    setBusy(true); setError('');
    try { await fn(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  function selectThread(id: string) {
    void action(async () => {
      await json('control/select', { thread: id });
      notify('Чат переключён'); onChanged(); onClose();
    });
  }
  function connectThread(e: FormEvent) {
    e.preventDefault();
    selectThread(threadId.trim());
  }
  function newThread(e: FormEvent) {
    e.preventDefault();
    void action(async () => {
      await json('control/new', { workspace: folder.trim() });
      notify('Новый чат создан'); onChanged(); onClose();
    });
  }
  function more() {
    if (!cursor) return;
    void action(async () => {
      const page = await json<Threads>('threads?cursor=' + encodeURIComponent(cursor));
      setThreads(old => [...old, ...page.threads.filter(t => !old.some(x => x.id === t.id))]); setCursor(page.nextCursor);
    });
  }
  return <dialog ref={dialog} className="control-dialog" onCancel={onClose}>
    <div className="control-head"><div><div className="eyebrow"><b /> BITWORLD</div><h2>Чаты и рабочие папки</h2></div>
      <button className="close-inspector" onClick={onClose} aria-label="Закрыть">×</button></div>
    <div className="control-body">
      {error && <p className="control-error" role="alert">{error}</p>}
      {!control && !error && <p>Загрузка…</p>}
      {control && <>
        <div className="control-current"><small>Текущий чат</small><strong>{current?.name || current?.preview || control.thread || 'Чат не выбран'}</strong>
          <code>{control.workspace}</code></div>
        <div className="thread-modes" role="group" aria-label="Подключение чата">
          <button className={mode === 'existing' ? 'selected' : ''} aria-pressed={mode === 'existing'} onClick={() => setMode('existing')}>Подключить чат</button>
          <button className={mode === 'new' ? 'selected' : ''} aria-pressed={mode === 'new'} onClick={() => setMode('new')}>Новый чат</button>
        </div>
        {mode === 'existing' ? <>
          <form onSubmit={connectThread} className="control-form">
            <label>ID сеанса Codex<input value={threadId} onChange={e => setThreadId(e.target.value)} required
              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" /></label>
            <button className="send" disabled={busy || !threadId.trim()}>Подключить по ID</button>
          </form>
          <label className="control-search">Поиск чата<input value={search} onChange={e => setSearch(e.target.value)} placeholder="Название или папка" /></label>
          <div className="thread-list">{threads.filter(t => [t.name, t.preview, t.cwd].join(' ').toLowerCase().includes(search.toLowerCase())).map(t =>
            <button key={t.id} className={t.id === control.thread ? 'current' : ''} disabled={busy || t.id === control.thread} onClick={() => selectThread(t.id)}>
              <strong>{t.name || t.preview || t.id}</strong><code>{t.cwd}</code><small>{t.model || ''}</small>
            </button>)}</div>
          {cursor && <button className="file-action" disabled={busy} onClick={more}>Загрузить ещё</button>}
          {!threads.length && <p>Локальные чаты пока не найдены.</p>}
        </> : <>
          <form onSubmit={newThread} className="control-form new-thread">
            <label>Папка нового чата<input list="workspace-list" value={folder} onChange={e => setFolder(e.target.value)} required placeholder="/абсолютный/путь" /></label>
            <datalist id="workspace-list">{workspaces.map(w => <option key={w} value={w} />)}</datalist>
            <p>Укажи существующую папку. Новый чат будет создан в ней.</p>
            <button className="send" disabled={busy || !folder.trim()}>Создать чат</button>
          </form>
        </>}
      </>}
    </div>
  </dialog>;
}

export function ApprovalRequests({ notify }: { notify: (s: string) => void }) {
  const [items, setItems] = useState<Approval[]>([]);
  useEffect(() => {
    if (!token) return;
    let alive = true;
    const poll = () => void json<{ approvals: Approval[] }>('approvals').then(d => { if (alive) setItems(d.approvals); }).catch(() => {});
    poll(); const timer = setInterval(poll, 2000);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  async function decide(id: string, decision: 'accept' | 'decline') {
    try { await json('approvals/decision', { id, decision }); setItems(old => old.filter(i => i.id !== id)); }
    catch (e) { notify(errorMessage(e)); }
  }
  if (!items.length) return null;
  return <aside className="approval-box" aria-label="Запросы разрешений">{items.map(a => <section key={a.id}>
    <strong>{a.method.includes('commandExecution') ? 'Разрешить команду?' : 'Разрешить изменение файла?'}</strong>
    <pre>{a.params.command || a.params.reason || JSON.stringify(a.params, null, 2)}</pre>
    {a.changes?.map(c => <div className="approval-diff" key={c.path}><code>{c.path}</code><pre>{c.diff}</pre></div>)}
    {a.method.includes('fileChange') && !a.changes?.length && <small>Ожидаем данные изменения для проверки.</small>}
    {a.params.cwd && <small>{a.params.cwd}</small>}
    <div><button onClick={() => void decide(a.id, 'decline')}>Отклонить</button><button
      disabled={a.method.includes('fileChange') && !a.changes?.length} onClick={() => void decide(a.id, 'accept')}>Разрешить один раз</button></div>
  </section>)}</aside>;
}

export function ChatModelControls({ thread, active, notify }: { thread: string; active: boolean; notify: (s: string) => void }) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [inherited, setInherited] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!active || !thread || !token) return;
    let alive = true;
    setError('');
    void Promise.all([json<Control>('control'), json<Catalog>('catalog'), json<Threads>('threads')])
      .then(([control, models, threads]) => {
        if (!alive || control.thread !== thread) return;
        setCatalog(models); setModel(control.settings.model || ''); setEffort(control.settings.effort || '');
        setInherited(threads.threads.find(t => t.id === thread)?.model || models.defaultModel || '');
      }).catch(e => { if (alive) setError(errorMessage(e)); });
    return () => { alive = false; };
  }, [thread, active]);
  const selected = catalog?.models.find(m => m.model === (model || inherited));
  async function save(nextModel: string, nextEffort: string) {
    const previous = { model, effort };
    setModel(nextModel); setEffort(nextEffort); setBusy(true); setError('');
    try {
      await json('control/settings', { model: nextModel || null, effort: nextEffort || null });
    } catch (e) {
      setModel(previous.model); setEffort(previous.effort); notify(errorMessage(e));
    } finally { setBusy(false); }
  }
  return <div className="chat-model-controls">
    <label>Модель <select aria-label="Модель Codex" value={model} disabled={!catalog || busy}
      onChange={e => void save(e.target.value, '')}>
      <option value="">Как в чате{inherited ? ' · ' + inherited : ''}</option>
      {catalog?.models.filter(m => !m.hidden || m.model === model).map(m => <option key={m.model} value={m.model}>{m.displayName || m.model}</option>)}
    </select></label>
    <label>Effort <select aria-label="Thinking effort" value={effort} disabled={!selected || busy}
      onChange={e => void save(e.target.value ? (model || inherited) : model, e.target.value)}>
      <option value="">По умолчанию</option>
      {selected?.supportedReasoningEfforts.map(e => <option key={e.reasoningEffort} value={e.reasoningEffort}>{e.reasoningEffort}</option>)}
    </select></label>
    {error && <small role="status" title={error}>Настройки недоступны</small>}
  </div>;
}
