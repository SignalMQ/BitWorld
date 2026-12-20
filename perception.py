"""Public tool results recorded in a Codex rollout. Reasoning is never ingested."""
import base64
import collections
import json
import pathlib
import re

MAX_EVENTS = 100
MAX_TEXT = 80000
MAX_IMAGE = 4 * 1024 * 1024
MAX_IMAGES_TOTAL = 12 * 1024 * 1024
ANSI = re.compile(r'\x1b\[[0-?]*[ -/]*[@-~]')
IMAGE = re.compile(r'^data:image/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$', re.I)
try:
    LOCAL_TOKEN = (pathlib.Path(__file__).resolve().parent / '.bitworld-token').read_text().strip()
except OSError:
    LOCAL_TOKEN = ''


def clean(text):
    text = ANSI.sub('', str(text))
    if LOCAL_TOKEN:
        text = text.replace(LOCAL_TOKEN, '[скрыто]')
    # Mask common credentials in tool output before sending it to the viewer.
    text = re.sub(r'(?i)(bearer\s+)[A-Za-z0-9._~+/=-]+', r'\1[скрыто]', text)
    text = re.sub(r'(?i)(#token=)[A-Za-z0-9_-]+', r'\1[скрыто]', text)
    text = re.sub(r'''(?ix)(["']?\b(?:password|secret|token|api[_-]?key|authorization|access[_-]?token)["']?\s*[:=]\s*)(["'])([^"'\n]*)(\2)''',
                  r'\1\2[скрыто]\4', text)
    text = re.sub(r'(?im)(\b(?:PASSWORD|SECRET|TOKEN|API_KEY|ACCESS_TOKEN)\s*=\s*)([^\s"\x27]+)', r'\1[скрыто]', text)
    text = re.sub(r'\bsk-[A-Za-z0-9_-]{16,}', '[скрыто]', text)
    return text


def output_blocks(output):
    blocks = output if isinstance(output, list) else [output]
    result = []
    budget = MAX_TEXT
    for block in blocks[:30]:
        if isinstance(block, dict) and block.get('type') in ('input_image', 'image'):
            url = block.get('image_url') or block.get('data') or ''
            if isinstance(url, str) and len(url) <= MAX_IMAGE and IMAGE.fullmatch(url):
                result.append({'type': 'image', 'url': url})
            else:
                result.append({'type': 'text', 'text': 'Изображение отсутствует в доступном формате.', 'truncated': False})
            continue
        if isinstance(block, dict):
            if block.get('type') not in ('input_text', 'output_text', 'text'):
                continue
            value = block.get('text', '')
        elif isinstance(block, str):
            value = block
        elif block is None:
            continue
        else:
            value = json.dumps(block, ensure_ascii=False)
        # The exec tool may serialize a command result as JSON. Display its
        # actual stdout with line breaks while retaining other tool results.
        value = str(value)
        if re.fullmatch(r'Script completed\nWall time [^\n]+\nOutput:\n?', value):
            continue
        try:
            parsed = json.loads(value)
            if isinstance(parsed, dict) and isinstance(parsed.get('output'), str) and (
                    'exit_code' in parsed or 'chunk_id' in parsed or 'wall_time_seconds' in parsed):
                value = parsed['output']
        except (ValueError, TypeError):
            pass
        value = clean(value)
        if not value:
            continue
        result.append({'type': 'text', 'text': value[:budget], 'truncated': len(value) > budget})
        budget -= min(budget, len(value))
        if budget <= 0:
            break
    return result


class PerceptionLog:
    def __init__(self):
        self.events = collections.OrderedDict()
        self.revision = 0
        self.serial = 0

    def start(self, call_id, name, stamp, activities):
        if not call_id:
            return
        self.serial += 1
        self.events[call_id] = {'id': 'p-' + str(self.serial), 'call': call_id, 'name': name,
                               'time': stamp, 'state': 'running', 'blocks': [], 'activities': activities,
                               'version': 1}
        self.trim()
        self.revision += 1

    def trim(self):
        while len(self.events) > MAX_EVENTS:
            self.events.popitem(last=False)

    def finish(self, call_id, output, name=None, stamp=''):
        event = self.events.get(call_id)
        if event is None and name:
            event = next((e for e in reversed(self.events.values())
                          if e['name'] == name and e['state'] == 'running'), None)
        if event is None:
            # Some direct tool results have no call ID in the rollout.
            if not name:
                return
            call_id = 'unpaired-' + str(self.serial + 1)
            self.start(call_id, name, stamp, [])
            event = self.events[call_id]
        event['blocks'] = output_blocks(output)
        event['state'] = 'completed'
        event['version'] += 1
        self.revision += 1
        total = sum(len(b['url']) for e in self.events.values() for b in e['blocks'] if b['type'] == 'image')
        if total > MAX_IMAGES_TOTAL:
            for e in self.events.values():
                for i, block in enumerate(e['blocks']):
                    if total <= MAX_IMAGES_TOTAL:
                        return
                    if block['type'] == 'image':
                        total -= len(block['url'])
                        e['blocks'][i] = {'type': 'text', 'text': 'Изображение удалено из буфера.', 'truncated': False}
                        e['version'] += 1

    def touch(self):
        # Activity records are updated in place by completed-item events.
        for event in list(self.events.values())[-3:]:
            event['version'] += 1
        self.revision += 1

    def stop(self):
        for event in self.events.values():
            if event['state'] == 'running':
                event['state'] = 'interrupted'
                event['version'] += 1
                self.revision += 1

    def summary(self, event):
        acts = event['activities']
        first = acts[0] if acts else {}
        files = [f for a in acts for f in a.get('files', [])]
        kind = 'image' if any(b['type'] == 'image' for b in event['blocks']) else (
            'file' if any(a.get('kind') == 'file' for a in acts) or files else
            'command' if any(a.get('kind') == 'command' for a in acts) else
            'plugin' if any(a.get('kind') == 'plugin' for a in acts) else 'tool')
        title = files[0]['path'] if files and kind == 'file' else first.get('title') or event['name']
        return {'id': event['id'], 'kind': kind, 'title': clean(title)[:180], 'time': event['time'],
                'state': event['state'], 'version': event['version']}

    def summaries(self):
        return [self.summary(e) for e in self.events.values()]

    def detail(self, ident):
        event = next((e for e in self.events.values() if e['id'] == ident), None)
        if not event:
            return None
        acts = []
        for a in event['activities']:
            row = {k: clean(a[k]) if isinstance(a[k], str) else a[k]
                   for k in ('kind', 'title', 'command', 'cwd', 'plugin', 'tool', 'arguments', 'exitCode', 'state') if k in a}
            row['files'] = [{k: clean(str(f.get(k) or '')) for k in ('path', 'operation', 'diff')}
                            for f in a.get('files', [])]
            acts.append(row)
        return {**self.summary(event), 'activities': acts, 'blocks': event['blocks']}
