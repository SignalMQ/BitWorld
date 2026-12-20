"""Small JSON-RPC client for the installed Codex app-server."""
import collections
import json
import subprocess
import threading
import time

class ActiveWriterError(RuntimeError):
    pass


class CodexBridge:
    def __init__(self):
        self.lock = threading.RLock()
        self.write_lock = threading.Lock()
        self.process = None
        self.pending = {}
        self.approvals = {}
        self.changes = collections.OrderedDict()
        self.loaded = set()
        self.serial = 0

    def write(self, message):
        with self.write_lock:
            if not self.process or self.process.poll() is not None:
                raise RuntimeError('Codex app-server недоступен')
            self.process.stdin.write(json.dumps(message, ensure_ascii=False) + '\n')
            self.process.stdin.flush()

    def read(self, proc):
        try:
            for line in proc.stdout:
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                ident = msg.get('id')
                if msg.get('method') in ('item/started', 'item/fileChange/patchUpdated'):
                    params = msg.get('params', {})
                    item = params.get('item', {})
                    changes = item.get('changes') if item.get('type') == 'fileChange' else params.get('changes')
                    item_id = item.get('id') or params.get('itemId')
                    if item_id and changes:
                        with self.lock:
                            self.changes[(params.get('threadId'), item_id)] = changes
                            while len(self.changes) > 100:
                                self.changes.popitem(last=False)
                if 'method' in msg and ident is not None:
                    method = msg['method']
                    if method in ('item/commandExecution/requestApproval', 'item/fileChange/requestApproval'):
                        with self.lock:
                            self.approvals[str(ident)] = msg
                    else:
                        self.write({'id': ident, 'error': {'code': -32601, 'message': 'Unsupported client request'}})
                elif ident is not None:
                    with self.lock:
                        waiter = self.pending.get(ident)
                    if waiter is not None:
                        waiter.append(msg)
                        waiter.event.set()
        finally:
            with self.lock:
                for waiter in self.pending.values():
                    if not waiter:
                        waiter.append({'error': {'message': 'Codex app-server остановлен'}})
                        waiter.event.set()
                if self.process is proc:
                    self.process = None
                    self.loaded.clear()
                    self.approvals.clear()

    def request(self, method, params=None, timeout=25):
        class Waiter(list):
            pass
        with self.lock:
            self.serial += 1
            ident = self.serial
            waiter = Waiter()
            waiter.event = threading.Event()
            self.pending[ident] = waiter
        try:
            self.write({'id': ident, 'method': method, 'params': params or {}})
            if not waiter.event.wait(timeout):
                raise RuntimeError('Codex не ответил вовремя')
            msg = waiter[0]
            if 'error' in msg:
                raise RuntimeError(str(msg['error'].get('message', 'Ошибка Codex')))
            return msg.get('result', {})
        finally:
            with self.lock:
                self.pending.pop(ident, None)

    def start(self):
        # Separate startup lock keeps the reader free to deliver initialize responses.
        if not hasattr(self, 'startup_lock'):
            with self.lock:
                if not hasattr(self, 'startup_lock'):
                    self.startup_lock = threading.Lock()
        with self.startup_lock:
            if self.process and self.process.poll() is None:
                return
            proc = subprocess.Popen(['codex', 'app-server', '--stdio'], stdin=subprocess.PIPE,
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                    text=True, bufsize=1)
            self.process = proc
            threading.Thread(target=self.read, args=(proc,), daemon=True).start()
            try:
                self.request('initialize', {'clientInfo': {'name': 'bitworld', 'title': 'BitWorld', 'version': '1.0'},
                                            'capabilities': {'experimentalApi': False, 'requestAttestation': False}})
                self.write({'method': 'initialized'})
            except Exception:
                proc.terminate()
                raise

    def call(self, method, params=None):
        self.start()
        return self.request(method, params)

    def approvals_snapshot(self):
        with self.lock:
            return [{'id': key, 'method': msg['method'], 'params': msg.get('params', {}),
                     'changes': self.changes.get((msg.get('params', {}).get('threadId'),
                                                  msg.get('params', {}).get('itemId')), [])}
                    for key, msg in self.approvals.items()]

    def decide(self, ident, decision):
        if decision not in ('accept', 'decline', 'cancel'):
            raise ValueError('Некорректное решение')
        with self.lock:
            msg = self.approvals.get(str(ident))
            if not msg:
                raise ValueError('Запрос уже закрыт')
            params = msg.get('params', {})
            if decision == 'accept' and msg['method'] == 'item/fileChange/requestApproval' and not self.changes.get(
                    (params.get('threadId'), params.get('itemId'))):
                raise ValueError('Изменения файла пока недоступны для проверки')
            self.write({'id': msg['id'], 'result': {'decision': decision}})
            self.approvals.pop(str(ident), None)

    def send(self, thread, message, model=None, effort=None):
        self.start()
        with self.lock:
            loaded = thread in self.loaded
        if not loaded:
            try:
                self.request('thread/resume', {'threadId': thread, 'excludeTurns': True})
            except RuntimeError as e:
                if 'active writer' in str(e).lower():
                    raise ActiveWriterError(str(e)) from e
                raise
            with self.lock:
                self.loaded.add(thread)
        params = {'threadId': thread, 'input': [{'type': 'text', 'text': message, 'text_elements': []}]}
        if model:
            params['model'] = model
        if effort:
            params['effort'] = effort
        return self.request('turn/start', params)

    def create(self, cwd, model=None, effort=None):
        params = {'cwd': cwd}
        if model:
            params['model'] = model
        if effort:
            params['config'] = {'model_reasoning_effort': effort}
        result = self.call('thread/start', params)
        with self.lock:
            self.loaded.add(result['thread']['id'])
        return result['thread']

    def close(self):
        if self.process and self.process.poll() is None:
            self.process.terminate()
