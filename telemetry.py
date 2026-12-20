"""Public session telemetry derived from Codex rollout events."""
import re

def number(value):
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) and value >= 0 else None

def usage_snapshot(info, stamp):
    if not isinstance(info, dict):
        return None
    total = info.get('total_token_usage') or {}
    last = info.get('last_token_usage') or {}
    if not total and not last:
        return None
    fields = ('input_tokens', 'cached_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'total_tokens')
    return {
        'total': {key: number(total.get(key)) for key in fields},
        'last': {key: number(last.get(key)) for key in fields},
        'contextWindow': number(info.get('model_context_window')),
        'time': stamp,
    }

def action_summary(name, raw):
    """Classify public tool calls for the workspace camera."""
    raw = str(raw or '')
    lower = raw.lower()
    if 'apply_patch' in lower or 'write_file' in lower:
        return 'files', 'Изменение файлов'
    if 'exec_command' in lower or name in ('exec_command', 'shell', 'shell_command'):
        match = re.search(r'\bcmd\s*:\s*([`"\'])(.*?)\1', raw, re.S)
        command = (match.group(2) if match else raw).strip()
        first = command.splitlines()[0] if command else ''
        if first.startswith('cat >') or first.startswith('cat >>'):
            return 'files', 'Запись ' + first.split()[2][:70] if len(first.split()) > 2 else 'Запись файла'
        if any(s in first.lower() for s in ('tsc', 'vite build', 'unittest', 'pytest', 'npm run', 'pnpm run', 'node --check')):
            return 'terminal', 'Проверка · ' + first[:90]
        if re.match(r'^(ls|rg|find|sed|head|tail|cat|pwd)\b', first):
            return 'files', 'Просмотр · ' + first[:90]
        return 'terminal', first[:100] or 'Выполнение команды'
    if 'view_image' in lower:
        return 'files', 'Просмотр изображения'
    if 'search' in lower or 'web' in name.lower():
        return 'feed', 'Поиск информации'
    if 'message' in name.lower() or 'thread' in name.lower():
        return 'chat', 'Работа с сообщениями'
    return 'agent', 'Инструмент · ' + str(name)[:70]

class Telemetry:
    def __init__(self):
        self.usage = None
        self.pending = {}
        self.last_action = None

    def start(self, call_id, name, raw, stamp):
        if not call_id:
            return
        target, title = action_summary(name, raw)
        action = {'target': target, 'title': title, 'state': 'running', 'time': stamp}
        self.pending[call_id] = action
        self.last_action = action

    def finish(self, call_id):
        action = self.pending.pop(call_id, None)
        if action:
            self.last_action = {**action, 'state': 'completed'}

    def stop(self):
        self.pending.clear()
        if self.last_action:
            self.last_action = {**self.last_action, 'state': 'completed'}

    def snapshot(self):
        current = next(reversed(self.pending.values())) if self.pending else self.last_action
        return {'usage': self.usage, 'action': current}
