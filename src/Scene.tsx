import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { mountScene, stationDefs, type StationTarget, type MapActivity } from './scene';
import type { ActivityRecord, AgentAction } from './api';

interface SceneProps {
  thread: string;
  running: boolean;
  action?: AgentAction | null;
  activities: ActivityRecord[];
  onStation: (target: StationTarget) => void;
  onInspect: (id?: string) => void;
  onOpenFile: (path: string) => void;
  onResults: () => void;
}

export function Scene({ thread, running, action, activities, onStation, onInspect, onOpenFile, onResults }: SceneProps) {
  const [firstPerson, setFirstPerson] = useState(true);
  const [follow, setFollow] = useState(true);
  const [showSpotlight, setShowSpotlight] = useState(true);
  const [demo, setDemo] = useState(false);
  const demoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = activities.filter(a => a.source === 'codex').at(-1);
  const record = latest;
  const active = record?.state === 'running';
  const file = record?.files?.find(f => ['read', 'write', 'add', 'update', 'delete'].includes(f.operation));
  const target: StationTarget = record?.kind === 'file' || file ? 'files' : record?.kind === 'command' ? 'terminal'
    : record?.kind === 'plugin' ? 'feed' : action?.target || 'agent';
  const view = useRef<MapActivity>({ target: 'agent', active: false });
  const runningRef = useRef(running);
  const canvas = useRef<HTMLCanvasElement>(null);
  const panel = useRef<HTMLElement>(null);
  const spotlight = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<StationTarget, HTMLButtonElement>());
  const engine = useRef<ReturnType<typeof mountScene> | null>(null);
  function stopDemo() {
    clearTimeout(demoTimer.current); engine.current?.stopDemo(); setDemo(false);
  }
  function toggleDemo() {
    if (demo) { stopDemo(); return; }
    setFirstPerson(false); engine.current?.reset(); engine.current?.demo(); setDemo(true);
    demoTimer.current = setTimeout(() => setDemo(false), 12000);
  }
  const station = stationDefs.find(s => s.target === target)!;
  useEffect(() => { runningRef.current = running; }, [running]);
  useEffect(() => {
    view.current = { target: follow || !firstPerson ? target : view.current.target,
      active: !!active, focus: follow && !!(record || action), firstPerson };
    if (firstPerson && spotlight.current) {
      spotlight.current.style.removeProperty('left');
      spotlight.current.style.removeProperty('top');
    }
  }, [target, active, follow, record, action, firstPerson]);
  useEffect(() => {
    if (!canvas.current) return;
    const scene = mountScene(canvas.current, () => runningRef.current, () => view.current, (target, x, y) => {
      const button = buttons.current.get(target);
      if (button) { button.style.left = x + 'px'; button.style.top = y + 'px'; }
      const card = spotlight.current, area = panel.current;
      if (!view.current.firstPerson && card && area && view.current.target === target) {
        const width = card.offsetWidth, height = card.offsetHeight;
        const left = Math.max(width / 2 + 8, Math.min(area.clientWidth - width / 2 - 8, x));
        const preferred = y > area.clientHeight * .55 ? y - height - 12 : y + 34;
        const top = Math.max(90, Math.min(area.clientHeight - height - 30, preferred));
        card.style.left = left + 'px'; card.style.top = top + 'px';
      }
    });
    engine.current = scene;
    return () => { clearTimeout(demoTimer.current); scene.dispose(); engine.current = null; };
  }, []);
  useEffect(() => {
    if (new URLSearchParams(location.search).get('demo') !== '1') return;
    const timer = setTimeout(() => {
      setFirstPerson(false); engine.current?.reset(); engine.current?.demo(); setDemo(true);
      demoTimer.current = setTimeout(() => setDemo(false), 12000);
      history.replaceState(null, '', location.pathname);
    }, 400);
    return () => clearTimeout(timer);
  }, []);
  const label = file || record?.kind === 'file' ? 'Файл' : record?.kind === 'command' ? 'Команда'
    : record?.kind === 'plugin' ? 'Плагин' : 'Действие';
  const title = file?.path || record?.command?.split('\n')[0] || record?.title;
  return <section className={'scene-panel' + (firstPerson ? ' first-person' : '')} ref={panel}>
    <div className="scene-heading">
      <div className="eyebrow"><b /> ПРОСТРАНСТВО СЕАНСА</div>
      <h1>{firstPerson ? 'Взгляд Codex' : '3D-карта'}</h1>
      <div className="subline">Codex <span> / </span> <code>{thread || '—'}</code></div>
    </div>
    <div className="scene-tools">
      <button className={'map-icon' + (firstPerson ? ' enabled' : '')}
        title={firstPerson ? 'Показать 3D-карту' : 'Вид от первого лица'}
        aria-label={firstPerson ? 'Показать 3D-карту' : 'Вид от первого лица'} aria-pressed={firstPerson}
        onClick={() => { stopDemo(); setFirstPerson(!firstPerson); engine.current?.reset(); }}>
        <svg viewBox="0 0 24 24">{firstPerson
          ? <><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3Z" /><path d="M9 3v15m6-12v15" /></>
          : <><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>}</svg>
      </button>
      <button className="map-icon" title="Действия агента" aria-label="Действия агента" onClick={onResults}>
        <svg viewBox="0 0 24 24"><path d="M5 6h14M5 12h14M5 18h14" /><circle cx="8" cy="6" r="1.5" /><circle cx="15" cy="12" r="1.5" /><circle cx="10" cy="18" r="1.5" /></svg>
      </button>
      <button className="map-icon" title={showSpotlight ? 'Скрыть метку действия' : 'Показать метку действия'}
        aria-label={showSpotlight ? 'Скрыть метку действия' : 'Показать метку действия'} aria-pressed={showSpotlight}
        onClick={() => setShowSpotlight(!showSpotlight)}>
        <svg viewBox="0 0 24 24"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" />
          {!showSpotlight && <path d="m3 3 18 18" />}</svg>
      </button>
      <button className="map-icon" onClick={toggleDemo} title={demo ? 'Остановить демонстрацию' : 'Демонстрация'}
        aria-label={demo ? 'Остановить демонстрацию' : 'Демонстрация'}>{demo
          ? <svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
          : <svg viewBox="0 0 24 24"><path d="m8 5 12 7-12 7Z" /></svg>}</button>
      <button className={'map-follow' + (follow ? ' enabled' : '')} aria-pressed={follow}
        title="Автонаведение" aria-label="Автонаведение" onClick={() => setFollow(!follow)}>
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7" /><circle cx="12" cy="12" r="2" />
          <path d="M12 2v4m0 12v4M2 12h4m12 0h4" /></svg></button>
      <button onClick={() => { stopDemo(); engine.current?.reset(); }} title="Восстановить вид" aria-label="Восстановить вид">↺</button>
    </div>
    <canvas ref={canvas} id="worldCanvas" onPointerDown={() => { if (demo) stopDemo(); }} aria-label={firstPerson ? "Вид рабочего пространства от первого лица" : "Интерактивная карта рабочего пространства"} />
    <div className="stations" hidden={firstPerson}>
      {stationDefs.map(s => <button key={s.target} className={'station' + (active && target === s.target ? ' working' : '')}
        ref={node => { if (node) buttons.current.set(s.target, node); else buttons.current.delete(s.target); }}
        style={{ '--station': s.color } as CSSProperties}
        onClick={() => onStation(s.target)}><i />{s.name}</button>)}
    </div>
    {record && showSpotlight && <div ref={spotlight} className={'map-spotlight' + (active ? ' is-active' : '')}
      style={{ '--spot-color': station.color } as CSSProperties}>
      <button className="spotlight-hide" aria-label="Скрыть метку действия" title="Скрыть метку"
        onClick={() => setShowSpotlight(false)}>×</button>
      <div className="spotlight-label"><i />{active ? 'В работе' : 'Последнее действие'} · {label}</div>
      <button className="spotlight-title" onClick={() => onInspect(record.id)} title={title}>{title || label}</button>
      {file && record.command && <small className="spotlight-command" title={record.command}>{record.command.split('\n')[0]}</small>}
      {file?.relativePath && <button className="spotlight-open" onClick={() => onOpenFile(file.relativePath!)}>Открыть файл ↗</button>}
    </div>}
    <div className="scene-hint"><span>◇</span> {firstPerson
      ? (follow ? 'Камера следует за действиями Codex' : 'Камера остановлена')
      : <>Перетаскивание — поворот <i /> Shift + перетаскивание — крен</>}</div>
  </section>;
}
