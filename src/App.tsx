import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { errorMessage, json, token, type SessionData } from './api';
import { Scene } from './Scene';
import { PerceptionWorkspace } from './Perception';
import { ChatPane, FilesPane, TerminalPane } from './Panels';
import { ActivityFeed, ActivityInspector } from './Activity';
import { TokenMeter } from './TokenMeter';
import { ApprovalRequests, ControlPanel, LimitsMeter } from './Control';
import type { StationTarget } from './scene';

type DockTab = 'chat' | 'terminal' | 'files' | 'results';
const emptySession: SessionData = { thread: '', connected: false, running: false, error: '', items: [] };

function Brand() {
  return <div className="brand"><span className="brand-icon"><svg viewBox="0 0 36 36" fill="none">
    <path d="M18 2 32 10v16l-14 8-14-8V10L18 2Z" /><path d="m4 10 14 8 14-8M18 18v16M11 6l14 8v9" />
  </svg></span><strong>BitWorld</strong></div>;
}
function TabIcon({ tab }: { tab: DockTab }) {
  return <svg viewBox="0 0 24 24">{tab === 'chat' ? <><path d="M4 5h16v12H9l-5 4V5Z" /><path d="M8 10h8M8 13h5" /></> :
    tab === 'terminal' ? <path d="m4 7 6 5-6 5M12 18h8" /> :
    tab === 'results' ? <path d="M4 5h16v14H4zM7 9h10M7 13h7" /> : <path d="M3 6h7l2 3h9v11H3z" />}</svg>;
}
export function App() {
  const [session, setSession] = useState(emptySession);
  const [tab, setTab] = useState<DockTab>('chat');
  const [collapsed, setCollapsed] = useState(false);
  const [feedWidth, setFeedWidth] = useState(310);
  const [dockHeight, setDockHeight] = useState(265);
  const workspaceRef = useRef<HTMLElement>(null);
  const upperRef = useRef<HTMLDivElement>(null);
  function resizeMove(e: PointerEvent<HTMLDivElement>, axis: 'x' | 'y') {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const rect = (axis === 'x' ? upperRef.current : workspaceRef.current)?.getBoundingClientRect();
    if (!rect) return;
    if (axis === 'x') setFeedWidth(Math.max(190, Math.min(rect.width * .48, rect.right - e.clientX)));
    else setDockHeight(Math.max(140, Math.min(rect.height - 350, rect.bottom - e.clientY)));
  }
  function resizeKey(e: KeyboardEvent<HTMLDivElement>, axis: 'x' | 'y') {
    const delta = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? 20 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? -20 : 0;
    if (!delta) return;
    e.preventDefault();
    if (axis === 'x') setFeedWidth(n => Math.max(190, Math.min((upperRef.current?.clientWidth || 900) * .48, n + delta)));
    else setDockHeight(n => Math.max(140, Math.min((workspaceRef.current?.clientHeight || 700) - 350, n + delta)));
  }
  const [toast, setToast] = useState('');
  const [clock, setClock] = useState('');
  const [offline, setOffline] = useState(!token);
  const [controlOpen, setControlOpen] = useState(false);
  const [selectedActivity, setSelectedActivity] = useState<string | null>(null);
  const [openRequest, setOpenRequest] = useState<{ path: string; id: number }>();
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const signature = useRef('');
  const refreshRef = useRef<() => void>(() => {});
  const notify = useCallback((message: string) => {
    setToast(message); clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 3800);
  }, []);
  useEffect(() => {
    let alive = true, busy = false;
    async function poll() {
      if (!token || busy) return;
      busy = true;
      try {
        const data = await json<SessionData>('session');
        if (!alive) return;
        setOffline(false);
        const key = JSON.stringify([data.thread, data.workspace, data.connected, data.running, data.error, data.usage, data.action,
          data.activityRevision, data.perceptionRevision, data.terminalRevision, data.items.map(i => i.id)]);
        if (key !== signature.current) { signature.current = key; setSession(data); }
      } catch { if (alive) setOffline(true); }
      finally { busy = false; }
    }
    refreshRef.current = () => void poll();
    void poll(); const timer = setInterval(poll, 1600);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  useEffect(() => {
    function tick() { setClock(new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })); }
    tick(); const timer = setInterval(tick, 10000);
    return () => { clearInterval(timer); clearTimeout(toastTimer.current); };
  }, []);
  function openTab(next: DockTab) { setTab(next); setCollapsed(false); }
  function station(target: StationTarget) {
    if (target === 'chat' || target === 'terminal' || target === 'files') openTab(target);
    else if (target === 'feed') { document.getElementById('feed')?.focus(); notify('Лента действий Codex'); }
    else notify(session.running ? 'Codex выполняет задачу' : 'Codex ожидает задачи');
  }
  const status = offline ? 'Нет связи' : session.connected ? 'Подключено' : 'Нет сеанса';
  const activities = session.activities || [];
  const inspected = activities.find(a => a.id === selectedActivity);
  function inspectLatest(id?: string) {
    const latest = activities.filter(a => a.source === 'codex').at(-1);
    if (id || latest) setSelectedActivity(id || latest!.id);
  }
  function openFile(path: string) {
    setOpenRequest(prev => ({ path, id: (prev?.id || 0) + 1 }));
    setSelectedActivity(null); openTab('files');
  }
  return <>
    <header className="topbar"><Brand /><span className="divider" /><span className="product">Codex Workspace</span>
      <div className="top-right"><button className="control-trigger" onClick={() => setControlOpen(true)}>Чаты и Workspace</button>
        <LimitsMeter /><TokenMeter usage={session.usage} /><span className={'status' + (offline || !session.connected ? ' off' : '')}><i /> {status}</span><span className="clock">{clock}</span></div>
    </header>
    <main className="workspace" ref={workspaceRef}>
      <div className="upper resizable-upper" ref={upperRef} style={{ '--feed-width': feedWidth + 'px' } as React.CSSProperties}>
        <Scene thread={session.thread} running={session.running} action={session.action} activities={activities}
          onStation={station} onInspect={inspectLatest} onOpenFile={openFile} onResults={() => openTab('results')} />
        <div className="panel-resizer horizontal" role="separator" aria-label="Ширина ленты" aria-orientation="vertical" tabIndex={0}
          onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)} onPointerMove={e => resizeMove(e, 'x')} onKeyDown={e => resizeKey(e, 'x')} />
        <ActivityFeed activities={activities} running={session.running} onSelect={setSelectedActivity} />
      </div>
      {!collapsed && <div className="panel-resizer vertical" role="separator" aria-label="Высота нижней панели" aria-orientation="horizontal" tabIndex={0}
        onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)} onPointerMove={e => resizeMove(e, 'y')} onKeyDown={e => resizeKey(e, 'y')} />}
      <section style={{ '--dock-height': dockHeight + 'px' } as React.CSSProperties} className={['dock', 'resizable-dock', tab === 'files' ? 'files-open' : '', tab === 'results' ? 'results-open' : '', collapsed ? 'collapsed' : ''].join(' ')}>
        <div className="dock-header">
          <div className="tabs" role="tablist">
            {([['chat', 'Чат'], ['terminal', 'Терминал'], ['files', 'Файлы'], ['results', 'Результаты']] as const).map(([key, label]) =>
              <button key={key} className={'tab' + (tab === key ? ' active' : '')} role="tab" aria-selected={tab === key}
                onClick={() => openTab(key)}><TabIcon tab={key} />{label}</button>)}
          </div>
          <span className="dock-status">{{ chat: 'Сеанс Codex', terminal: 'Локальная оболочка Bash', files: 'Файлы проекта', results: 'Результаты инструментов' }[tab]}</span>
          <button className="collapse" onClick={() => setCollapsed(!collapsed)} title={collapsed ? 'Развернуть панель' : 'Свернуть панель'}
            aria-label={collapsed ? 'Развернуть панель' : 'Свернуть панель'}>{collapsed ? '⌃' : '⌄'}</button>
        </div>
        <div className="pane-host" hidden={tab !== 'chat'}><ChatPane key={session.thread} thread={session.thread} items={session.items} notify={notify} active={tab === 'chat' && !collapsed} refresh={() => refreshRef.current()} onManage={() => setControlOpen(true)} /></div>
        <div className="pane-host" hidden={tab !== 'terminal'}><TerminalPane key={session.workspace || 'root'} notify={notify} active={tab === 'terminal' && !collapsed} /></div>
        <div className="pane-host" hidden={tab !== 'files'}>{token && <FilesPane key={session.workspace || 'root'} notify={notify} openRequest={openRequest} />}</div>
        {tab === 'results' && <div className="results-dock"><PerceptionWorkspace key={session.thread} events={session.perceptions || []} /></div>}
      </section>
    </main>
    {controlOpen && <ControlPanel onClose={() => setControlOpen(false)} onChanged={() => refreshRef.current()} notify={notify} />}
    <ApprovalRequests notify={notify} />
    {inspected && <ActivityInspector record={inspected} onClose={() => setSelectedActivity(null)} onOpenFile={openFile}
      onTerminal={() => { setSelectedActivity(null); openTab('terminal'); }} />}
    <div role="status" className={'toast' + (toast ? ' show' : '')}>{toast}</div>
  </>;
}
