export type EventKind = 'user' | 'assistant' | 'command' | 'file' | 'tool';
export interface SessionItem {
  id: number;
  kind: EventKind;
  title: string;
  detail: string;
  time: string;
  command?: string;
  cwd?: string;
  exitCode?: number | null;
}
export interface SessionData {
  thread: string;
  workspace?: string;
  connected: boolean;
  running: boolean;
  error: string;
  items: SessionItem[];
  usage?: TokenUsage | null;
  action?: AgentAction | null;
  activities?: ActivityRecord[];
  activityRevision?: number;
  terminalRevision?: number;
  perceptions?: PerceptionSummary[];
  perceptionRevision?: number;
}
export interface PerceptionSummary {
  id: string;
  kind: 'file' | 'command' | 'plugin' | 'image' | 'tool';
  title: string;
  time: string;
  state: 'running' | 'completed' | 'interrupted';
  version: number;
}
export type PerceptionBlock = { type: 'text'; text: string; truncated: boolean } | { type: 'image'; url: string };
export interface PerceptionDetail extends PerceptionSummary {
  blocks: PerceptionBlock[];
  activities: { kind: string; title: string; command?: string; cwd?: string; plugin?: string; tool?: string;
    arguments?: string; exitCode?: number | null; files: { path: string; operation: string; diff: string }[] }[];
}
export interface ActivityFile {
  path: string;
  relativePath: string | null;
  operation: string;
  diff: string;
}
export interface ActivityRecord {
  id: string;
  kind: 'command' | 'file' | 'plugin' | 'tool';
  title: string;
  time: string;
  source: 'codex' | 'user';
  state: 'running' | 'completed' | 'failed' | 'submitted';
  command?: string;
  cwd?: string;
  output?: string;
  exitCode?: number | null;
  files?: ActivityFile[];
  plugin?: string;
  tool?: string;
  arguments?: string;
}
export interface UsageCounts {
  input_tokens: number | null;
  cached_input_tokens: number | null;
  output_tokens: number | null;
  reasoning_output_tokens: number | null;
  total_tokens: number | null;
}
export interface TokenUsage {
  total: UsageCounts;
  last: UsageCounts;
  contextWindow: number | null;
  time: string;
}
export interface AgentAction {
  target: 'agent' | 'chat' | 'terminal' | 'feed' | 'files';
  title: string;
  state: 'running' | 'completed';
  time: string;
}
export interface FileEntry {
  name: string;
  path: string;
  directory: boolean;
  size: number | null;
  modified: number;
}
export type Preview =
  | { type: 'text'; text: string; truncated: boolean; size: number }
  | { type: 'image'; mime: string; size: number }
  | { type: 'binary'; size: number };

function launchToken() {
  const hashToken = new URLSearchParams(location.hash.slice(1)).get('token');
  const token = hashToken || sessionStorage.getItem('bitworld-token') || '';
  if (hashToken) {
    sessionStorage.setItem('bitworld-token', hashToken);
    history.replaceState(null, '', location.pathname + location.search);
  }
  return token;
}
export const token = launchToken();
export class ApiError extends Error {
  code?: string;
  constructor(message: string, code?: string) { super(message); this.code = code; }
}
export async function request(endpoint: string, body?: unknown): Promise<Response> {
  const response = await fetch('/api/' + endpoint, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'X-BitWorld-Token': token,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({})) as { error?: string; code?: string };
    throw new ApiError(data.error || 'Ошибка соединения', data.code);
  }
  return response;
}
export async function json<T>(endpoint: string, body?: unknown): Promise<T> {
  return (await request(endpoint, body)).json() as Promise<T>;
}
export const fileQuery = (path: string) => '?path=' + encodeURIComponent(path);
export function sizeLabel(n: number | null) {
  if (n === null) return '';
  if (n < 1024) return n + ' Б';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' КБ';
  return (n / 1048576).toFixed(1) + ' МБ';
}
export function timeOf(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('ru-RU', {
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}
export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
