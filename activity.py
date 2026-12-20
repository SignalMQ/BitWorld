"""Structured public Codex activity for the workspace inspector."""
import collections
import json
import pathlib
import re
import shlex

LIMIT = 180
TEXT_LIMIT = 16000
TOOL_CALL = re.compile(r'\btools\.([A-Za-z_][A-Za-z0-9_]*)\s*\(')

def tool_calls(text):
    """Find tool invocations outside JavaScript strings and comments."""
    i = 0
    while i < len(text):
        if text.startswith('//', i):
            end = text.find('\n', i + 2)
            i = len(text) if end < 0 else end + 1
        elif text.startswith('/*', i):
            end = text.find('*/', i + 2)
            i = len(text) if end < 0 else end + 2
        elif text[i] in ('"', "'", '`'):
            quote = text[i]
            i += 1
            while i < len(text):
                if text[i] == '\\':
                    i += 2
                elif text[i] == quote:
                    i += 1
                    break
                else:
                    i += 1
        else:
            match = TOOL_CALL.match(text, i)
            if match:
                yield match
                i = match.end()
            else:
                i += 1

def clipped(value, limit=TEXT_LIMIT):
    if isinstance(value, str):
        return value[:limit]
    return json.dumps(value, ensure_ascii=False, indent=2, default=str)[:limit]

def redact(value):
    if isinstance(value, dict):
        return {str(k): '[скрыто]' if re.search(r'password|secret|token|api.?key|authorization|credential', str(k), re.I)
                else redact(v) for k, v in value.items()}
    if isinstance(value, list):
        return [redact(v) for v in value[:100]]
    if isinstance(value, str):
        value = re.sub(r'(?i)(\b(?:password|secret|token|api[_-]?key|authorization)\s*[:=]\s*)(["\x27])[^"\x27]*\2',
                       r'\1\2[скрыто]\2', value)
        value = re.sub(r'(?i)(#token=)[A-Za-z0-9_-]+', r'\1[скрыто]', value)
    return value

def relative_path(value, root):
    p = pathlib.Path(str(value))
    if '..' in p.parts:
        return None
    if p.is_absolute():
        try:
            return p.relative_to(root).as_posix()
        except ValueError:
            return None
    if '..' in p.parts or not p.parts:
        return None
    return p.as_posix()

def command_text(value):
    if isinstance(value, list):
        return str(value[-1]) if value else ''
    return str(value or '')

def call_arguments(raw, start):
    """Extract the argument expression of a public tool call without evaluating it."""
    depth, quote, escape = 1, None, False
    for i in range(start, min(len(raw), start + 24000)):
        c = raw[i]
        if quote:
            if escape:
                escape = False
            elif c == '\\':
                escape = True
            elif c == quote:
                quote = None
        elif c in ('"', "'", '`'):
            quote = c
        elif c == '(':
            depth += 1
        elif c == ')':
            depth -= 1
            if not depth:
                return raw[start:i].strip()[:24000]
    return ''

def string_argument(args, name):
    match = re.search(r'\b' + re.escape(name) + r'\s*:\s*([\`"\x27])', args)
    if not match:
        return None
    quote = match.group(1)
    start = match.end()
    i = start
    while i < len(args):
        if args[i] == '\\':
            i += 2
        elif args[i] == quote:
            raw = args[start:i]
            return re.sub(r'\\([\\\`"\x27nrt])',
                          lambda m: {'n': '\n', 'r': '\r', 't': '\t'}.get(m[1], m[1]), raw)
        else:
            i += 1
    return None

def patch_paths(raw, root):
    text = raw.replace('\\n', '\n')
    changes = []
    current = None
    for line in text.splitlines():
        match = re.match(r'^\*\*\* (Add|Update|Delete) File: (.+)', line)
        if match:
            kind, path = match.groups()
            path = path.strip()[:500]
            current = {'path': path, 'relativePath': relative_path(path, root),
                       'operation': {'Add': 'add', 'Update': 'update', 'Delete': 'delete'}[kind], 'diff': ''}
            changes.append(current)
        elif line.startswith('***'):
            current = None
        elif current is not None and (line.startswith(('@@', '+', '-', ' ')) or not line):
            current['diff'] = (current['diff'] + line + '\n')[:12000]
    return changes[:30]

def command_paths(command, root, cwd=None):
    """Recognize simple file reads and redirections before the command finishes."""
    base = pathlib.Path(cwd or root)
    if not base.is_absolute():
        base = pathlib.Path(root) / base
    result = []
    def add(path, operation):
        if not path or any(c in path for c in '$`*?\n'):
            return
        candidate = base / path
        try:
            relative = candidate.resolve().relative_to(pathlib.Path(root).resolve()).as_posix()
            if operation == 'read' and not candidate.is_file():
                return
        except (OSError, ValueError, RuntimeError):
            return
        if not any(f['relativePath'] == relative for f in result):
            result.append({'path': relative, 'relativePath': relative, 'operation': operation, 'diff': ''})
    for match in re.finditer(r'(?:^|\n)\s*cat\s*>>?\s*([^\s<;|&]+)', command):
        add(match.group(1).strip('"\x27'), 'write')
    for line in command.splitlines():
        try:
            words = shlex.split(line, comments=True)
        except ValueError:
            continue
        if not words or words[0] not in ('cat', 'head', 'tail', 'sed', 'rg', 'less', 'bat'):
            continue
        for word in words[1:]:
            if word in ('|', '>', '>>', ';', '&&'):
                break
            if not word.startswith('-'):
                add(word, 'read')
    return result[:30]

def file_changes(changes, root):
    if isinstance(changes, dict):
        pairs = changes.items()
    elif isinstance(changes, list):
        pairs = ((c.get('path', ''), c) for c in changes if isinstance(c, dict))
    else:
        pairs = []
    result = []
    for path, change in pairs:
        if not isinstance(change, dict) or not path:
            continue
        result.append({'path': str(path)[:500], 'relativePath': relative_path(path, root),
                       'operation': str(change.get('type') or change.get('kind') or 'update')[:30],
                       'diff': clipped(change.get('unified_diff') or change.get('diff') or '', 12000)})
        if len(result) >= 30:
            break
    return result

class ActivityLog:
    def __init__(self, root):
        self.root = root
        self.records = collections.deque(maxlen=LIMIT)
        self.calls = {}
        self.serial = 0
        self.revision = 0

    def add(self, kind, title, stamp, **extra):
        self.serial += 1
        record = {'id': 'a-' + str(self.serial), 'kind': kind, 'title': title[:180],
                  'time': stamp, 'source': 'codex', 'state': 'running', **extra}
        self.records.append(record)
        self.revision += 1
        # Calls older than the visible buffer cannot be inspected.
        live_ids = {r['id'] for r in self.records}
        self.calls = {k: v for k, v in self.calls.items() if all(r['id'] in live_ids for r in v)}
        return record

    def start(self, call_id, name, raw, stamp):
        if not call_id:
            return
        text = raw if isinstance(raw, str) else clipped(redact(raw), 4000)
        matches = list(tool_calls(text)) if name == 'exec' else []
        tools = [(m.group(1), call_arguments(text, m.end())) for m in matches] or [(name, text[:4000])]
        records = []
        for tool, args in tools[:20]:
            if tool in ('exec_command', 'shell', 'shell_command'):
                cmd = string_argument(args, 'cmd')
                if cmd is None:
                    cmd = args
                title = cmd.strip().splitlines()[0] if cmd.strip() else 'Команда'
                cwd = string_argument(args, 'workdir') or str(self.root)
                records.append(self.add('command', title, stamp, command=cmd[:12000], cwd=cwd,
                                        files=command_paths(cmd, self.root, cwd)))
            elif tool == 'apply_patch':
                records.append(self.add('file', 'Изменение файлов', stamp, files=patch_paths(args, self.root)))
            elif tool.startswith('mcp__') or name.startswith('mcp__'):
                parts = tool.split('__')
                plugin = parts[1] if len(parts) > 2 else 'MCP'
                operation = parts[2] if len(parts) > 2 else tool
                records.append(self.add('plugin', operation, stamp, plugin=plugin, tool=operation,
                                        arguments=clipped(redact(args), 4000)))
            elif tool == 'view_image':
                records.append(self.add('tool', 'Просмотр изображения', stamp, tool=tool))
            elif tool not in ('write_stdin',):
                records.append(self.add('tool', tool, stamp, tool=tool))
        self.calls[call_id] = records

    def finish(self, call_id):
        records = self.calls.pop(call_id, [])
        for record in records:
            if record['state'] == 'running':
                record['state'] = 'completed'
        if records:
            self.revision += 1

    def pending(self, kind, tool=None):
        return next((r for r in reversed(self.records) if r['kind'] == kind and r['state'] == 'running'
                     and (not tool or r.get('tool') == tool)), None)

    def completed_item(self, item, stamp):
        typ = item.get('type')
        if typ == 'CommandExecution':
            cmd = command_text(item.get('command'))
            record = self.pending('command') or self.add('command', cmd.splitlines()[0] if cmd else 'Команда', stamp)
            code = item.get('exit_code')
            record.update(command=cmd[:12000], output=clipped(item.get('aggregated_output') or ''),
                          cwd=str(item.get('cwd') or '')[:500], exitCode=code,
                          state='failed' if code not in (None, 0) or item.get('status') == 'failed' else 'completed')
            paths = []
            for parsed in item.get('parsed_cmd') or []:
                path = parsed.get('path') if isinstance(parsed, dict) else None
                if isinstance(path, str):
                    base = pathlib.Path(item.get('cwd') or self.root)
                    resolved = str(base / path) if not pathlib.Path(path).is_absolute() else path
                    paths.append({'path': path[:500], 'relativePath': relative_path(resolved, self.root),
                                  'operation': parsed.get('type', 'read'), 'diff': ''})
            # Shell redirections describe a requested write, even when Codex
            # does not emit a separate FileChange event.
            for match in re.finditer(r'(?:^|\n)\s*cat\s*>>?\s*([^\s<;|&]+)', cmd):
                path = match.group(1).strip('"\x27')
                if path and not any(p['path'] == path for p in paths):
                    paths.append({'path': path[:500], 'relativePath': relative_path(path, self.root),
                                  'operation': 'write', 'diff': ''})
            if paths:
                for previous in record.get('files') or []:
                    if not any(p['relativePath'] == previous['relativePath'] for p in paths):
                        paths.append(previous)
                record['files'] = paths[:30]
        elif typ in ('FileChange', 'FileChanges'):
            changes = file_changes(item.get('changes'), self.root)
            record = self.pending('file') or self.add('file', 'Изменение файлов', stamp)
            for change in changes:
                if not change['diff']:
                    change['diff'] = next((f['diff'] for f in record.get('files') or []
                                           if f['relativePath'] == change['relativePath']), '')
            record.update(files=changes, state='failed' if item.get('status') in ('failed', 'declined') else 'completed')
            if item.get('stderr'):
                record['output'] = clipped(item['stderr'])
        elif typ == 'McpToolCall':
            tool = str(item.get('tool') or 'tool')
            plugin = str(item.get('pluginId') or item.get('server') or 'MCP')
            record = self.pending('plugin', tool) or self.add('plugin', tool, stamp)
            record.update(plugin=plugin, tool=tool, arguments=clipped(redact(item.get('arguments') or {}), 4000),
                          output=clipped(redact(item.get('result') or {})),
                          state='failed' if item.get('status') in ('failed', 'error') else 'completed')
        else:
            return
        self.revision += 1

    def stop(self):
        for record in self.records:
            if record['state'] == 'running':
                record['state'] = 'completed'
                self.revision += 1

    def snapshot(self):
        return list(self.records)
