#!/usr/bin/env python3
"""Local Codex workspace viewer. Only the selected session is exposed."""
import argparse
import collections
import hmac
import http.server
import json
import mimetypes
import os
import pathlib
import pty
import re
import secrets
import select
import signal
import shutil
import file_access
from activity import ActivityLog
from perception import PerceptionLog
from codex_bridge import ActiveWriterError, CodexBridge
from datetime import datetime, timezone
from telemetry import Telemetry, action_summary, usage_snapshot
import subprocess
import threading
import time
import urllib.parse
import webbrowser

ROOT = pathlib.Path(__file__).resolve().parent
UUID = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')
DIST = ROOT / 'dist'
ANSI = re.compile(r'\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\)|[=>])')

def local_token():
    """Keep browser sessions valid across local server restarts."""
    path = ROOT / '.bitworld-token'
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        if path.is_symlink() or path.stat().st_mode & 0o077:
            raise ValueError('Файл .bitworld-token должен быть доступен только владельцу')
        token = path.read_text().strip()
        if not re.fullmatch(r'[A-Za-z0-9_-]{32,128}', token):
            raise ValueError('Некорректный файл .bitworld-token')
        return token
    token = secrets.token_urlsafe(32)
    with os.fdopen(fd, 'w') as f:
        f.write(token + '\n')
    return token

def locate(thread):
    if not UUID.fullmatch(thread):
        raise ValueError('Некорректный ID сеанса')
    home = pathlib.Path(os.environ.get('CODEX_HOME', pathlib.Path.home() / '.codex'))
    matches = list((home / 'sessions').glob('**/*' + thread + '*.jsonl'))
    return max(matches, key=lambda p: p.stat().st_mtime) if matches else None

def thread_root(thread):
    path = locate(thread)
    if path:
        try:
            with path.open() as f:
                for _ in range(10):
                    row = json.loads(f.readline())
                    if row.get('type') == 'session_meta':
                        cwd = row.get('payload', {}).get('cwd')
                        if cwd and pathlib.Path(cwd).is_dir():
                            return pathlib.Path(cwd).resolve()
                        break
        except (OSError, ValueError, TypeError):
            pass
    return ROOT

def text_content(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return '\n'.join(str(c.get('text', '')) for c in content if isinstance(c, dict) and c.get('type', '').lower() in ('text', 'input_text', 'output_text'))
    return ''

class Session:
    def __init__(self, thread, root=ROOT):
        self.root = root
        self.thread = thread
        self.path = locate(thread) if thread else None
        self.offset = 0
        self.items = collections.deque(maxlen=500)
        self.running = False
        self.lock = threading.Lock()
        self.last_time = ''
        self.serial = 0
        self.telemetry = Telemetry()
        self.activity = ActivityLog(self.root)
        self.perception = PerceptionLog()
        self.error = '' if self.path or not thread else 'Файл сеанса не найден'

    def refresh(self):
        with self.lock:
            if not self.path:
                if not self.thread:
                    return
                self.path = locate(self.thread)
                if not self.path:
                    return
                self.error = ''
            try:
                with self.path.open('rb') as f:
                    if self.path.stat().st_size < self.offset:
                        self.offset = 0
                        self.items.clear()
                        self.telemetry = Telemetry()
                        self.activity = ActivityLog(self.root)
                        self.perception = PerceptionLog()
                        self.running = False
                    f.seek(self.offset)
                    while True:
                        start = f.tell()
                        line = f.readline()
                        if not line or not line.endswith(b'\n'):
                            f.seek(start)
                            break
                        try:
                            row = json.loads(line)
                            self.consume(row)
                        except (ValueError, TypeError, KeyError, AttributeError):
                            pass
                    self.offset = f.tell()
            except OSError as e:
                self.error = str(e)

    def add(self, kind, title, detail, stamp, extra=None):
        self.serial += 1
        self.items.append({'id': self.serial, 'kind': kind, 'title': title,
                           'detail': detail[:12000], 'time': stamp, **(extra or {})})

    def consume(self, row):
        p = row.get('payload') or {}
        stamp = row.get('timestamp', '')
        if row.get('type') == 'event_msg':
            typ = p.get('type')
            if typ == 'task_started':
                self.running = True
            elif typ in ('task_complete', 'turn_aborted', 'task_failed'):
                self.running = False
                self.telemetry.stop()
                self.activity.stop()
                self.perception.stop()
            elif typ == 'token_count':
                usage = usage_snapshot(p.get('info'), stamp)
                if usage:
                    self.telemetry.usage = usage
            elif typ == 'item_completed':
                item = p.get('item') or {}
                revision = self.activity.revision
                self.activity.completed_item(item, stamp)
                if revision != self.activity.revision:
                    self.perception.touch()
                it = item.get('type')
                if it in ('UserMessage', 'AgentMessage'):
                    content = text_content(item.get('content'))
                    if content:
                        self.add('user' if it == 'UserMessage' else 'assistant',
                                 'Вы' if it == 'UserMessage' else 'Codex', content, stamp)
                elif it == 'CommandExecution':
                    cmd = item.get('command', '')
                    if isinstance(cmd, list):
                        cmd = cmd[-1] if cmd else ''
                    if not self.telemetry.pending:
                        target, title = action_summary('shell', cmd)
                        self.telemetry.last_action = {'target': target, 'title': title, 'state': 'completed', 'time': stamp}
                    output = item.get('aggregated_output', '')
                    first = str(cmd).splitlines()[0] if str(cmd).splitlines() else 'Команда'
                    if first.startswith('cat > '):
                        first = 'Запись ' + first.split()[2]
                    elif first.startswith('python3 - <<'):
                        first = 'Выполнение скрипта Python'
                    self.add('command', first[:180], str(output), stamp,
                             {'command': str(cmd), 'exitCode': item.get('exit_code')})
                elif it in ('FileChange', 'FileChanges'):
                    if not self.telemetry.pending:
                        self.telemetry.last_action = {'target': 'files', 'title': 'Изменение файлов', 'state': 'completed', 'time': stamp}
                    self.add('file', 'Изменение файлов', json.dumps(item.get('changes', []), ensure_ascii=False), stamp)
                elif it in ('McpToolCall', 'DynamicToolCall', 'WebSearch', 'ImageView'):
                    name = item.get('tool') or item.get('query') or it
                    self.add('tool', str(name), '', stamp)
        elif row.get('type') == 'response_item' and p.get('type') in ('custom_tool_call', 'function_call'):
            name = p.get('name', 'tool')
            raw = p.get('input') or p.get('arguments') or ''
            self.telemetry.start(p.get('call_id'), name, raw, stamp)
            self.activity.start(p.get('call_id'), name, raw, stamp)
            self.perception.start(p.get('call_id'), name, stamp, self.activity.calls.get(p.get('call_id'), []))
            # Tool calls are public actions. Reasoning and tool output records are never returned.
            if name == 'exec' and 'tools.exec_command' in str(raw):
                return
            title = 'Просмотр изображения' if 'view_image' in str(raw) else ('Инструмент · ' + str(name))
            self.add('tool', title, str(raw)[:1600], stamp)
        elif row.get('type') == 'response_item' and p.get('type') in ('custom_tool_call_output', 'function_call_output'):
            self.perception.finish(p.get('call_id'), p.get('output'), p.get('name'), stamp)
            self.telemetry.finish(p.get('call_id'))
            self.activity.finish(p.get('call_id'))
            self.perception.touch()

    def snapshot(self):
        self.refresh()
        with self.lock:
            return {'thread': self.thread, 'connected': bool(self.path) and not self.error,
                    'running': self.running, 'error': self.error, 'items': list(self.items),
                    'activities': self.activity.snapshot(), 'activityRevision': self.activity.revision,
                    'perceptions': self.perception.summaries(), 'perceptionRevision': self.perception.revision,
                    **self.telemetry.snapshot()}

    def perception_detail(self, ident):
        self.refresh()
        with self.lock:
            return self.perception.detail(ident)

class Terminal:
    def __init__(self, root=ROOT):
        self.root = root
        self.lock = threading.Lock()
        self.output = ''
        self.revision = 0
        self.pid = None
        self.fd = None
        self.history = collections.deque(maxlen=100)
        self.serial = 0
        self.history_revision = 0
        self.pending = collections.deque()
        self.prompt_seen = False
        self.cwd = str(self.root)
        self.capture = ''
        self.marker_buffer = ''

    def start(self):
        with self.lock:
            if self.pid:
                return
            self.prompt_seen = False
            self.marker_buffer = ''
            self.capture = ''
            self.cwd = str(self.root)
            pid, fd = pty.fork()
            if pid == 0:
                os.chdir(self.root)
                env = os.environ.copy()
                prompt = '''__bw_status=$?; printf '\\033]777;bitworld;%s;%s\\007' "$__bw_status" "$PWD"'''
                env.update({'TERM': 'dumb', 'PS1': 'bitworld $ ', 'PROMPT_COMMAND': prompt})
                os.execvpe('bash', ['bash', '--noprofile', '--norc', '-i'], env)
            self.pid, self.fd = pid, fd
            threading.Thread(target=self.read, args=(fd, pid), daemon=True).start()

    def read(self, fd, pid):
        import codecs
        decoder = codecs.getincrementaldecoder('utf-8')('replace')
        try:
            while True:
                ready, _, _ = select.select([fd], [], [], 1)
                if not ready:
                    continue
                data = os.read(fd, 8192)
                if not data:
                    break
                self.consume_output(decoder.decode(data))
        except OSError:
            pass
        finally:
            exit_code = None
            try:
                os.close(fd)
                _, status = os.waitpid(pid, 0)
                exit_code = os.waitstatus_to_exitcode(status)
            except OSError:
                pass
            with self.lock:
                if self.pending:
                    record = self.pending.popleft()
                    record.update(output=self.capture[-12000:], exitCode=exit_code,
                                  state='failed' if exit_code not in (None, 0) else 'completed')
                    for remaining in self.pending:
                        remaining.update(state='failed', output='Терминал завершился до выполнения команды.')
                    self.pending.clear()
                    self.history_revision += 1
                self.pid = self.fd = None
                self.output += '\n[Терминал завершён]\n'
                self.revision += 1

    def consume_output(self, text):
        # Bash emits a private prompt marker carrying the previous exit code
        # and current directory. PTY reads may split that marker.
        prefix = '\x1b]777;bitworld;'
        marker = re.compile(re.escape(prefix) + r'(\d+);([^\x07]*)\x07')
        with self.lock:
            text = self.marker_buffer + text
            self.marker_buffer = ''
            pos = 0
            for match in marker.finditer(text):
                self.append_output(text[pos:match.start()])
                code, cwd = int(match.group(1)), match.group(2)
                if self.prompt_seen and self.pending:
                    record = self.pending.popleft()
                    output = self.capture.replace('bitworld $ ', '', 1)
                    first, sep, rest = output.partition('\n')
                    if sep and first.strip() == record['command'].strip():
                        output = rest
                    record.update(output=output[-12000:], exitCode=code,
                                  state='failed' if code else 'completed')
                    self.history_revision += 1
                self.prompt_seen = True
                self.cwd = cwd
                self.capture = ''
                pos = match.end()
            remainder = text[pos:]
            marker_start = remainder.find(prefix)
            if marker_start >= 0:
                self.marker_buffer = remainder[marker_start:]
                remainder = remainder[:marker_start]
            else:
                for n in range(min(len(prefix) - 1, len(remainder)), 0, -1):
                    if remainder.endswith(prefix[:n]):
                        self.marker_buffer = remainder[-n:]
                        remainder = remainder[:-n]
                        break
            self.append_output(remainder)

    def append_output(self, text):
        # Called with self.lock held.
        clean = ANSI.sub('', text).replace('\r\n', '\n').replace('\r', '')
        if not clean:
            return
        self.output = (self.output + clean)[-120000:]
        self.revision += 1
        if self.pending:
            self.capture = (self.capture + clean)[-12000:]

    def write(self, value):
        self.start()
        with self.lock:
            if self.fd is None:
                raise RuntimeError('Терминал завершён')
            os.write(self.fd, value.encode('utf-8'))

    def submit(self, command):
        if not isinstance(command, str) or not command.strip() or len(command) > 8192 or '\n' in command or '\r' in command:
            raise ValueError('Введите однострочную команду до 8192 символов')
        self.start()
        with self.lock:
            if self.fd is None:
                raise RuntimeError('Терминал завершён')
            self.serial += 1
            record = {'id': 'u-' + str(self.serial), 'kind': 'command',
                      'source': 'user', 'state': 'submitted', 'title': command[:180],
                      'command': command, 'cwd': self.cwd, 'time': datetime.now(timezone.utc).isoformat()}
            if not self.pending:
                self.capture = ''
            self.pending.append(record)
            try:
                os.write(self.fd, (command + '\n').encode('utf-8'))
            except OSError:
                self.pending.pop()
                raise
            self.history.append(record)
            self.history_revision += 1

    def history_snapshot(self):
        with self.lock:
            return [dict(record) for record in self.history]

    def snapshot(self):
        self.start()
        with self.lock:
            return {'output': self.output, 'revision': self.revision, 'active': bool(self.pid)}

    def close(self):
        with self.lock:
            pid = self.pid
        if pid:
            try:
                os.kill(pid, signal.SIGHUP)
            except ProcessLookupError:
                pass

def thread_info(thread):
    return {k: thread.get(k) for k in ('id', 'name', 'preview', 'cwd', 'updatedAt', 'model', 'reasoningEffort')}

def validate_settings(bridge, data):
    model, effort = data.get('model') or None, data.get('effort') or None
    if not model and not effort:
        return None, None
    if not isinstance(model, str) or (effort is not None and not isinstance(effort, str)):
        raise ValueError('Выберите модель для настройки усилия')
    models = bridge.call('model/list', {'limit': 100}).get('data', [])
    selected = next((m for m in models if m.get('model') == model), None)
    if not selected:
        raise ValueError('Модель отсутствует в каталоге Codex')
    if effort and effort not in [e.get('reasoningEffort') for e in selected.get('supportedReasoningEfforts', [])]:
        raise ValueError('Уровень усилия не поддерживается выбранной моделью')
    return model, effort

def queue_message(thread, message, root):
    try:
        proc = subprocess.run(['codex', 'queue', '--thread', thread, '--message', message, '--resume'],
                              cwd=root, capture_output=True, text=True, timeout=45)
    except subprocess.TimeoutExpired as e:
        raise ValueError('Не удалось подтвердить постановку в очередь. Проверьте чат перед повтором.') from e
    output = (proc.stdout + '\n' + proc.stderr).strip()
    if proc.returncode:
        raise RuntimeError(output[-1800:] or 'Ошибка очереди Codex')
    if re.search(r'(?:failed|unable|could not|cannot|couldn.t).*?(?:resume|writer)|active writer', output, re.I):
        return 'Сообщение в очереди Codex. Возобновление не удалось, откройте чат в Codex для продолжения.'
    return 'Сообщение добавлено в очередь Codex'

def dispatch_chat(workspace, session, root, message, use_thread_settings=False):
    settings = workspace.settings_for(session.thread)
    session.refresh()
    with workspace.bridge.lock:
        owned = session.thread in workspace.bridge.loaded
    # Existing chats can already have a writer in the desktop app. The CLI
    # queue does not require this app-server to resume the thread.
    if use_thread_settings or (not owned and not any(settings.values())):
        return queue_message(session.thread, message, root)
    if session.running:
        raise ActiveWriterError('Чат уже выполняет задачу. Можно поставить сообщение в очередь с настройками чата.')
    try:
        workspace.bridge.send(session.thread, message, settings.get('model'), settings.get('effort'))
    except ActiveWriterError as e:
        raise ActiveWriterError('Чат открыт в другом Codex. Можно поставить сообщение в очередь с настройками чата.') from e
    return 'Сообщение передано Codex'


class Workspace:
    """Keep each selected thread and workspace isolated in the local viewer."""
    def __init__(self, thread, root=ROOT):
        self.lock = threading.RLock()
        self.bridge = CodexBridge()
        self.sessions = {}
        self.terminals = {}
        self.settings = {}
        if thread:
            self.select(thread, root)
        else:
            self.root = pathlib.Path(root).resolve()
            self.session = Session('', self.root)
            self.terminal = Terminal(self.root)
            self.terminals[str(self.root)] = self.terminal

    def select(self, thread, root):
        if not isinstance(root, (str, pathlib.Path)) or not root:
            raise ValueError('Рабочая папка недоступна')
        root = pathlib.Path(root).resolve()
        if not UUID.fullmatch(thread) or not root.is_dir():
            raise ValueError('Некорректный чат или рабочая папка')
        with self.lock:
            key = (thread, str(root))
            if key not in self.sessions:
                self.sessions[key] = Session(thread, root)
            if str(root) not in self.terminals:
                self.terminals[str(root)] = Terminal(root)
            self.root = root
            self.session = self.sessions[key]
            self.terminal = self.terminals[str(root)]

    def current(self):
        with self.lock:
            return self.root, self.session, self.terminal

    def settings_for(self, thread):
        with self.lock:
            return dict(self.settings.get(thread, {}))

    def save(self):
        with self.lock:
            data = {'thread': self.session.thread, 'workspace': str(self.root), 'settings': self.settings}
            path = ROOT / '.bitworld-ui.json'
            temp = ROOT / '.bitworld-ui.json.tmp'
            fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, 'w') as f:
                json.dump(data, f, ensure_ascii=False)
            os.replace(temp, path)

    def close(self):
        self.bridge.close()
        for terminal in self.terminals.values():
            terminal.close()


def main():
    parser = argparse.ArgumentParser(description='BitWorld Codex workspace')
    default_file = ROOT / '.bitworld-thread'
    default = os.environ.get('CODEX_THREAD_ID') or (default_file.read_text().strip() if default_file.exists() else '')
    parser.add_argument('--thread', default=default, help='UUID сеанса Codex')
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--no-open', action='store_true')
    args = parser.parse_args()
    if args.thread and not UUID.fullmatch(args.thread):
        parser.error('Некорректный ID сеанса. Укажите --thread UUID')
    workspace = Workspace(args.thread, thread_root(args.thread) if args.thread else ROOT)
    saved = ROOT / '.bitworld-ui.json'
    if not any(arg == '--thread' or arg.startswith('--thread=') for arg in __import__('sys').argv[1:]) and saved.is_file():
        try:
            state = json.loads(saved.read_text())
            workspace.select(state['thread'], state['workspace'])
            workspace.settings = state.get('settings', {})
        except (ValueError, OSError, KeyError, TypeError):
            pass
    try:
        token = local_token()
    except (ValueError, OSError) as e:
        parser.error(str(e))
    send_lock = threading.Lock()

    class Handler(http.server.BaseHTTPRequestHandler):
        server_version = 'BitWorld'
        def log_message(self, *_):
            pass

        def reply(self, status, body, content_type='application/json; charset=utf-8'):
            data = json.dumps(body, ensure_ascii=False).encode() if not isinstance(body, bytes) else body
            self.send_response(status)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Referrer-Policy', 'no-referrer')
            self.send_header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' blob: data:; frame-ancestors 'none'; base-uri 'none'")
            self.end_headers()
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def send_download(self, stream, name, content_type='application/octet-stream'):
            stream.seek(0, os.SEEK_END)
            size = stream.tell()
            stream.seek(0)
            self.send_response(200)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(size))
            self.send_header('Content-Disposition', "attachment; filename*=UTF-8''" + urllib.parse.quote(name, safe=''))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.end_headers()
            try:
                shutil.copyfileobj(stream, self.wfile, 64 * 1024)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def valid_host(self):
            port = self.server.server_address[1]
            return self.headers.get('Host') in (f'127.0.0.1:{port}', f'localhost:{port}')

        def authorized(self):
            return self.valid_host() and hmac.compare_digest(self.headers.get('X-BitWorld-Token', ''), token)

        def do_GET(self):
            if not self.valid_host():
                return self.reply(403, {'error': 'Недопустимый адрес'})
            path = urllib.parse.urlsplit(self.path).path
            if path in ('/', '/index.html') or path.startswith('/assets/'):
                relative = 'index.html' if path in ('/', '/index.html') else urllib.parse.unquote(path.lstrip('/'))
                file = (DIST / relative).resolve()
                if not file.is_relative_to(DIST.resolve()) or not file.is_file():
                    return self.reply(404, {'error': 'Сначала соберите интерфейс командой npm run build'})
                mime = mimetypes.guess_type(file.name)[0] or 'application/octet-stream'
                return self.reply(200, file.read_bytes(), mime)
            if not self.authorized():
                return self.reply(403, {'error': 'Требуется ключ запуска'})
            root, session, terminal = workspace.current()
            if path == '/api/perception':
                ident = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query).get('id', [''])[0]
                detail = session.perception_detail(ident)
                return self.reply(200, detail) if detail else self.reply(404, {'error': 'Результат больше недоступен'})
            if path in ('/api/files', '/api/preview', '/api/file', '/api/archive'):
                relative = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query, keep_blank_values=True).get('path', [''])[0]
                try:
                    if path == '/api/files':
                        return self.reply(200, {'entries': file_access.entries(root, relative), 'path': relative})
                    if path == '/api/preview':
                        return self.reply(200, file_access.preview(root, relative))
                    if path == '/api/file':
                        target = file_access.resolve(root, relative)
                        if not target.is_file():
                            raise ValueError('Это не файл')
                        with target.open('rb') as stream:
                            return self.send_download(stream, target.name)
                    if path == '/api/archive':
                        folder = file_access.resolve(root, relative)
                        with file_access.archive(root, relative) as stream:
                            return self.send_download(stream, (folder.name or 'workspace') + '.zip', 'application/zip')
                except (ValueError, OSError) as e:
                    return self.reply(400, {'error': str(e)})
            if path == '/api/control':
                return self.reply(200, {'thread': session.thread, 'workspace': str(root),
                                       'settings': workspace.settings_for(session.thread)})
            if path in ('/api/catalog', '/api/limits', '/api/threads'):
                try:
                    bridge = workspace.bridge
                    if path == '/api/catalog':
                        result = bridge.call('model/list', {'limit': 100})
                        config = bridge.call('config/read', {'cwd': str(root)}).get('config', {})
                        return self.reply(200, {'models': result.get('data', []),
                                                'defaultModel': config.get('model'),
                                                'defaultEffort': config.get('model_reasoning_effort')})
                    if path == '/api/limits':
                        result = bridge.call('account/rateLimits/read', {'excludeResetCreditDetails': True})
                        return self.reply(200, {k: result.get(k) for k in
                            ('ordinaryUsageAllowed', 'rateLimits', 'rateLimitsByLimitId', 'rateLimitResetCredits')})
                    cursor = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query).get('cursor', [None])[0]
                    result = bridge.call('thread/list', {'limit': 100, 'sortKey': 'updated_at',
                                                         'modelProviders': [], 'cursor': cursor})
                    return self.reply(200, {'threads': [thread_info(t) for t in result.get('data', [])],
                                            'nextCursor': result.get('nextCursor')})
                except (RuntimeError, OSError, ValueError) as e:
                    return self.reply(503, {'error': str(e)})
            if path == '/api/approvals':
                return self.reply(200, {'approvals': workspace.bridge.approvals_snapshot()})
            if path == '/api/session':
                data = session.snapshot()
                data['workspace'] = str(root)
                data['activities'] = sorted(data['activities'] + terminal.history_snapshot(), key=lambda a: a['time'])[-200:]
                data['terminalRevision'] = terminal.history_revision
                return self.reply(200, data)
            if path == '/api/terminal':
                return self.reply(200, terminal.snapshot())
            return self.reply(404, {'error': 'Не найдено'})

        def do_POST(self):
            origin = self.headers.get('Origin')
            if not self.authorized() or (origin and origin != 'http://' + self.headers.get('Host', '')):
                return self.reply(403, {'error': 'Доступ запрещён'})
            try:
                size = int(self.headers.get('Content-Length', '0'))
                if size < 1 or size > 32768:
                    raise ValueError('Недопустимый размер запроса')
                data = json.loads(self.rfile.read(size))
                root, session, terminal = workspace.current()
                if self.path == '/api/control/settings':
                    model, effort = validate_settings(workspace.bridge, data)
                    with workspace.lock:
                        workspace.settings[session.thread] = {'model': model, 'effort': effort}
                        workspace.save()
                    return self.reply(200, {'ok': True})
                if self.path == '/api/control/select':
                    thread = data.get('thread', '')
                    if not isinstance(thread, str) or not UUID.fullmatch(thread):
                        raise ValueError('Некорректный ID чата')
                    info = workspace.bridge.call('thread/read', {'threadId': thread}).get('thread', {})
                    workspace.select(thread, info.get('cwd', ''))
                    workspace.save()
                    return self.reply(200, {'ok': True})
                if self.path == '/api/control/new':
                    folder = data.get('workspace', '')
                    if not isinstance(folder, str) or not pathlib.Path(folder).is_absolute() or not pathlib.Path(folder).is_dir():
                        raise ValueError('Укажите существующую абсолютную папку')
                    model, effort = validate_settings(workspace.bridge, data)
                    info = workspace.bridge.create(str(pathlib.Path(folder).resolve()), model, effort)
                    workspace.select(info['id'], info['cwd'])
                    with workspace.lock:
                        workspace.settings[info['id']] = {'model': model, 'effort': effort}
                        workspace.save()
                    return self.reply(200, {'ok': True, 'thread': info['id']})
                if self.path == '/api/approvals/decision':
                    workspace.bridge.decide(data.get('id'), data.get('decision'))
                    return self.reply(200, {'ok': True})
                if self.path == '/api/terminal/command':
                    terminal.submit(data.get('command'))
                    return self.reply(200, {'ok': True})
                if self.path == '/api/terminal':
                    value = data.get('input', '')
                    if not isinstance(value, str) or len(value) > 8192:
                        raise ValueError('Недопустимый ввод')
                    terminal.write(value)
                    return self.reply(200, {'ok': True})
                if self.path == '/api/chat':
                    if not session.thread:
                        raise ValueError('Сначала создайте или выберите чат')
                    msg = data.get('message', '')
                    if not isinstance(msg, str) or not msg.strip() or len(msg) > 16000:
                        raise ValueError('Введите сообщение до 16000 символов')
                    with send_lock:
                        try:
                            notice = dispatch_chat(workspace, session, root, msg.strip(),
                                                   data.get('queueWithThreadSettings') is True)
                        except ActiveWriterError as e:
                            return self.reply(409, {'error': str(e), 'code': 'active_writer'})
                    return self.reply(200, {'ok': True, 'notice': notice})
                return self.reply(404, {'error': 'Не найдено'})
            except (ValueError, OSError, subprocess.TimeoutExpired, RuntimeError) as e:
                return self.reply(400, {'error': str(e)})

    server = http.server.ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    server.daemon_threads = True
    url = f'http://127.0.0.1:{server.server_address[1]}/#token={token}'
    print('BitWorld · Codex workspace', flush=True)
    print('Сеанс:', workspace.current()[1].thread, flush=True)
    print('Откройте локальный адрес:', url, flush=True)
    print('Остановка — Ctrl+C', flush=True)
    if not args.no_open:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    def stop_server(*_):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, stop_server)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        workspace.close()
        server.server_close()

if __name__ == '__main__':
    main()
