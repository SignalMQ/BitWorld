"""Read-only workspace file access for the local BitWorld server."""
import os
import pathlib
import tempfile
import zipfile

PREVIEW_LIMIT = 128 * 1024
IMAGE_LIMIT = 12 * 1024 * 1024
ARCHIVE_LIMIT = 256 * 1024 * 1024
ARCHIVE_FILES = 5000
IMAGE_TYPES = {'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
               '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp'}
SENSITIVE = {'credentials', 'credentials.json', 'secrets', 'secrets.json',
             'id_rsa', 'id_ed25519', 'id_ecdsa', 'auth.json', 'config.toml'}
SENSITIVE_EXT = {'.pem', '.key', '.p12', '.pfx', '.keystore'}
EXCLUDED = {'node_modules', '__pycache__'}

def allowed(name):
    p = pathlib.PurePath(name)
    return bool(name) and not name.startswith('.') and name.lower() not in SENSITIVE | EXCLUDED and p.suffix.lower() not in SENSITIVE_EXT

def resolve(root, relative):
    if not isinstance(relative, str) or '\x00' in relative or '\\' in relative:
        raise ValueError('Некорректный путь')
    rel = pathlib.PurePosixPath(relative)
    if rel.is_absolute() or any(not allowed(p) or p == '..' for p in rel.parts):
        raise ValueError('Путь недоступен')
    current = pathlib.Path(root).resolve()
    for part in rel.parts:
        current = current / part
        if current.is_symlink():
            raise ValueError('Символические ссылки недоступны')
    if not current.exists():
        raise FileNotFoundError('Файл не найден')
    if not current.resolve().is_relative_to(pathlib.Path(root).resolve()):
        raise ValueError('Путь вне проекта')
    return current

def entries(root, relative=''):
    folder = resolve(root, relative)
    if not folder.is_dir():
        raise ValueError('Это не папка')
    result = []
    for p in folder.iterdir():
        if not allowed(p.name) or p.is_symlink():
            continue
        try:
            stat = p.stat()
            if not p.is_dir() and not p.is_file():
                continue
            result.append({'name': p.name, 'path': p.relative_to(root).as_posix(),
                           'directory': p.is_dir(), 'size': stat.st_size if p.is_file() else None,
                           'modified': stat.st_mtime})
        except OSError:
            continue
    return sorted(result, key=lambda e: (not e['directory'], e['name'].casefold()))

def preview(root, relative):
    p = resolve(root, relative)
    if not p.is_file():
        raise ValueError('Это не файл')
    size = p.stat().st_size
    ext = p.suffix.lower()
    if ext in IMAGE_TYPES and size <= IMAGE_LIMIT:
        return {'type': 'image', 'mime': IMAGE_TYPES[ext], 'size': size}
    with p.open('rb') as f:
        data = f.read(PREVIEW_LIMIT + 1)
    truncated = len(data) > PREVIEW_LIMIT
    data = data[:PREVIEW_LIMIT]
    if b'\x00' in data:
        return {'type': 'binary', 'size': size}
    try:
        text = data.decode('utf-8-sig')
    except UnicodeDecodeError:
        # The size limit may split a UTF-8 character.
        try:
            text = data[:-3].decode('utf-8-sig') if truncated else None
        except UnicodeDecodeError:
            text = None
        if text is None:
            return {'type': 'binary', 'size': size}
    if any(ord(c) < 32 and c not in '\n\r\t\f' for c in text):
        return {'type': 'binary', 'size': size}
    return {'type': 'text', 'text': text, 'truncated': truncated, 'size': size}

def archive(root, relative):
    folder = resolve(root, relative)
    if not folder.is_dir():
        raise ValueError('Это не папка')
    out = tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024)
    count = total = 0
    try:
        with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
            for base, dirs, files in os.walk(folder, followlinks=False):
                base = pathlib.Path(base)
                dirs[:] = sorted(n for n in dirs if allowed(n) and not (base / n).is_symlink())
                for name in sorted(files):
                    p = base / name
                    if not allowed(name) or p.is_symlink() or not p.is_file():
                        continue
                    # Revalidate each path, including its parent directories.
                    p = resolve(root, p.relative_to(root).as_posix())
                    count += 1
                    total += p.stat().st_size
                    if count > ARCHIVE_FILES or total > ARCHIVE_LIMIT:
                        raise ValueError('Архив превышает лимит 5000 файлов или 256 МБ')
                    z.write(p, p.relative_to(folder).as_posix())
        out.seek(0)
        return out
    except BaseException:
        out.close()
        raise
