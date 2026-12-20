import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, errorMessage, fileQuery, json, request, sizeLabel, timeOf, type FileEntry, type Preview, type SessionItem } from './api';
import { Markdown } from './Markdown';
import { ChatModelControls } from './Control';

type Notify = (message: string) => void;
export function ChatPane({ thread, items, notify, refresh, active, onManage }: { thread: string; items: SessionItem[]; notify: Notify; refresh: () => void; active: boolean; onManage: () => void }) {
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [queueChoice, setQueueChoice] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const messages = items.filter(i => i.kind === 'user' || i.kind === 'assistant').slice(-80);
  const lastId = messages.at(-1)?.id;
  useLayoutEffect(() => {
    if (active && follow.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [lastId, active]);
  function send(event: FormEvent) {
    event.preventDefault();
    void submitMessage(false);
  }
  async function submitMessage(useThreadSettings: boolean) {
    if (!thread || !message.trim() || sending) return;
    setSending(true);
    try {
      const result = await json<{ notice: string }>('chat', { message: message.trim(), queueWithThreadSettings: useThreadSettings });
      setMessage(''); setQueueChoice(''); notify(result.notice || 'Сообщение передано Codex'); refresh();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'active_writer') setQueueChoice(e.message);
      else notify(errorMessage(e));
    }
    finally { setSending(false); }
  }
  return <div className="pane">
    <div className="chat-log" ref={log} onScroll={e => {
      const n = e.currentTarget; follow.current = n.scrollHeight - n.scrollTop - n.clientHeight < 45;
    }}>
      {!messages.length && <div className="empty">{thread ? 'Сообщений пока нет.' : 'Подключите существующий чат Codex или создайте новый.'}</div>}
      {messages.map(m => <div className={'chat-message ' + m.kind} key={m.id}>
        <div className="avatar">{m.kind === 'user' ? 'Я' : 'C'}</div>
        <div className="message-body"><strong className="message-author">{m.title} · {timeOf(m.time)}</strong>
          <Markdown text={m.detail} /></div>
      </div>)}
    </div>
    {queueChoice && <div className="queue-choice" role="status"><span>{queueChoice} Настройки BitWorld для этого сообщения не применятся.</span>
      <button className="file-action" disabled={sending} onClick={() => void submitMessage(true)}>В очередь с моделью чата</button></div>}
    <div className="chat-session-controls">
      <button className="file-action" onClick={onManage}>{thread ? 'Сменить чат' : 'Подключить или создать чат'}</button>
      {thread && <ChatModelControls thread={thread} active={active} notify={notify} />}
    </div>
    <form className="compose" onSubmit={send}>
      <textarea value={message} disabled={!thread} onChange={e => { setMessage(e.target.value); setQueueChoice(''); }} rows={1} maxLength={16000}
        placeholder="Сообщение для Codex…" aria-label="Сообщение для Codex" required
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
      <button type="submit" className="send" disabled={sending || !thread}>Отправить <span>↑</span></button>
    </form>
  </div>;
}

interface TerminalData { output: string; revision: number; active: boolean }
export function TerminalPane({ notify, active }: { notify: Notify; active: boolean }) {
  const [output, setOutput] = useState('');
  const [command, setCommand] = useState('');
  const log = useRef<HTMLPreElement>(null);
  const history = useRef<string[]>([]);
  const historyIndex = useRef(0);
  const follow = useRef(true);
  useEffect(() => {
    if (!active) return;
    let alive = true, busy = false;
    async function poll() {
      if (busy) return;
      busy = true;
      try {
        const data = await json<TerminalData>('terminal');
        if (alive) setOutput(data.output);
      } catch (e) { if (alive) notify(errorMessage(e)); }
      finally { busy = false; }
    }
    void poll();
    const timer = setInterval(poll, 350);
    return () => { alive = false; clearInterval(timer); };
  }, [notify, active]);
  useLayoutEffect(() => { if (follow.current && log.current) log.current.scrollTop = log.current.scrollHeight; }, [output]);
  async function write(input: string) {
    try { await json('terminal', { input }); } catch (e) { notify(errorMessage(e)); }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (command) history.current.push(command);
    historyIndex.current = history.current.length;
    if (!command.trim()) return;
    void json('terminal/command', { command }).catch(e => notify(errorMessage(e)));
    setCommand('');
  }
  return <div className="pane">
    <pre className="terminal-log" ref={log} tabIndex={0} onScroll={e => {
      const n = e.currentTarget; follow.current = n.scrollHeight - n.scrollTop - n.clientHeight < 45;
    }}>{output}</pre>
    <form className="terminal-input" onSubmit={submit}><span>›</span>
      <input value={command} onChange={e => setCommand(e.target.value)} autoComplete="off" spellCheck={false}
        placeholder="Введите команду…" aria-label="Команда терминала" onKeyDown={e => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            historyIndex.current = Math.max(0, Math.min(history.current.length, historyIndex.current + (e.key === 'ArrowUp' ? -1 : 1)));
            setCommand(history.current[historyIndex.current] || '');
          }
          if (e.ctrlKey && e.key.toLowerCase() === 'c') { e.preventDefault(); void write('\x03'); }
        }} />
      <button type="submit">Выполнить ↵</button><button type="button" onClick={() => void write('\x03')}>Ctrl+C</button>
    </form>
  </div>;
}

async function saveFile(endpoint: 'file' | 'archive', path: string, name: string, notify: Notify) {
  try {
    const response = await request(endpoint + fileQuery(path));
    const url = URL.createObjectURL(await response.blob());
    const a = document.createElement('a'); a.href = url; a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  } catch (e) { notify(errorMessage(e)); }
}

export function FilesPane({ notify, openRequest }: { notify: Notify; openRequest?: { path: string; id: number } }) {
  const [path, setPath] = useState('');
  const [revision, setRevision] = useState(0);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [selected, setSelected] = useState<FileEntry | null>(null);
  const [filter, setFilter] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [image, setImage] = useState('');
  const [error, setError] = useState('');
  const [previewError, setPreviewError] = useState('');
  const [loading, setLoading] = useState(true);
  const opened = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (openRequest) setPath(openRequest.path.split('/').slice(0, -1).join('/'));
  }, [openRequest]);
  useEffect(() => {
    if (!openRequest || loading || opened.current === openRequest.id) return;
    const parts = openRequest.path.split('/');
    if (path !== parts.slice(0, -1).join('/')) return;
    const file = entries.find(f => f.path === openRequest.path && !f.directory);
    if (file) { setSelected(file); opened.current = openRequest.id; }
  }, [openRequest, path, entries, loading]);
  useEffect(() => {
    let alive = true;
    setLoading(true); setError(''); setSelected(null); setPreview(null); setFilter('');
    void json<{ entries: FileEntry[] }>('files' + fileQuery(path)).then(data => {
      if (alive) setEntries(data.entries);
    }).catch(e => { if (alive) setError(errorMessage(e)); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [path, revision]);
  useEffect(() => {
    let alive = true, url = '';
    setPreview(null); setImage(''); setPreviewError('');
    if (!selected) return;
    void (async () => {
      try {
        const data = await json<Preview>('preview' + fileQuery(selected.path));
        if (!alive) return;
        setPreview(data);
        if (data.type === 'image') {
          const blob = await (await request('file' + fileQuery(selected.path))).blob();
          if (!alive) return;
          url = URL.createObjectURL(new Blob([blob], { type: data.mime })); setImage(url);
        }
      } catch (e) { if (alive) setPreviewError(errorMessage(e)); }
    })();
    return () => { alive = false; if (url) URL.revokeObjectURL(url); };
  }, [selected, notify]);
  const parts = path ? path.split('/') : [];
  const visible = entries.filter(f => f.name.toLocaleLowerCase().includes(filter.toLocaleLowerCase()));
  return <div className="pane files-pane">
    <div className="file-toolbar">
      <nav className="breadcrumbs" aria-label="Путь к папке">
        {['Проект', ...parts].map((name, i) => <span key={i}>{i > 0 && <span className="crumb-sep">/</span>}
          <button className="crumb" onClick={() => setPath(parts.slice(0, i).join('/'))}>{name}</button></span>)}
      </nav>
      <button className="file-action" title="Обновить" onClick={() => setRevision(n => n + 1)}>↺</button>
      <button className="file-action" onClick={() => void saveFile('archive', path, (parts.at(-1) || 'BitWorld') + '.zip', notify)}>↓ Папка ZIP</button>
    </div>
    <div className="file-browser">
      <div className="file-list-wrap">
        <input className="file-filter" value={filter} onChange={e => setFilter(e.target.value)} placeholder="Фильтр по имени…" aria-label="Фильтр файлов" />
        <div className="file-list">
          {path && <button className="file-row" onClick={() => setPath(parts.slice(0, -1).join('/'))}>↰ На уровень выше</button>}
          {loading && <div className="empty">Загрузка…</div>}
          {error && <div className="empty">{error}</div>}
          {!loading && !error && !visible.length && <div className="empty">Файлов нет</div>}
          {!loading && !error && visible.map(f => <button key={f.path} className={'file-row' + (selected?.path === f.path ? ' chosen' : '')}
            title={f.name} onClick={() => f.directory ? setPath(f.path) : setSelected(f)}>
            <span className={'file-glyph' + (f.directory ? ' folder' : '')}>{f.directory ? '▰' : '▤'}</span>
            <span className="file-name">{f.name}</span><span className="file-size">{f.directory ? '' : sizeLabel(f.size)}</span>
          </button>)}
        </div>
      </div>
      <div className="file-preview">
        <div className="preview-head"><span>{selected ? selected.name + ' · ' + sizeLabel(selected.size) : 'Выберите файл'}</span>
          <button className="file-action" disabled={!selected} onClick={() => selected && void saveFile('file', selected.path, selected.name, notify)}>↓ Скачать</button>
        </div>
        <div className="preview-body">
          {previewError || (!selected ? 'Предпросмотр появится здесь.' : !preview ? 'Загрузка…' :
            preview.type === 'text' ? <><pre className="preview-text">{preview.text}</pre>{preview.truncated && <div className="empty">Показаны первые 128 КБ</div>}</> :
              preview.type === 'image' ? image && <img className="preview-image" src={image} alt={selected.name} /> : 'Бинарный файл. Доступно скачивание.')}
        </div>
      </div>
    </div>
  </div>;
}
