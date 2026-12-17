"""Rebuild the OS-08 handoff from a verified 6d5d788 working copy only."""
import hashlib
import os
from pathlib import Path
import re
import stat
import subprocess
import zipfile
from collections import Counter

ROOT = Path(__file__).resolve().parents[2]
os.chdir(ROOT)
DEST = Path('验证/OS-08')
BASE = '6d5d788ca66df54eb4a7a13ff13c523c8f7f5906'
NAME = 'skylore-core-t02-6d5d788.zip'
os.umask(0o077)


def git(*args):
    return subprocess.check_output(['git', *args])


def require(test, message):
    if not test:
        raise SystemExit(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def content(name):
    p = Path(name)
    require(not p.is_absolute() and '..' not in p.parts and not re.search(r'[\x00-\x1f\\]', name), name)
    require(p.resolve() == ROOT/p and p.is_file() and not p.is_symlink(), 'unsafe source '+name)
    require(not set(p.parts) & {'.git', '.skylore', 'api', '构建', 'node_modules', 'profile', 'cache'}, name)
    require(not any(i.startswith('.env') or i.endswith('.app') for i in p.parts), name)
    require(p.name not in {'runtime.json', 'runtime-index.json', 'install.json', 'last-stop.json', '.DS_Store'}, name)
    require(p.suffix in {'.swift', '.sh', '.ps1', '.cmd', '.mjs', '.js', '.cjs', '.py', '.md',
                         '.txt', '.json', '.jsonl', '.plist', '.tsv', '.sha256', '.yaml', '.tap', '.tests', '.observed'}
            or name in {'.gitignore', 'skylore', 'core/media/skylore.png'}, name)
    data = p.read_bytes()
    if p.suffix != '.png':
        text = data.decode('utf8')
        require(not re.search(r'-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|(?:sk-[a-zA-Z0-9_-]{36,}|gh[pousr]_\w{30,})'
                              r'|"(?:secret|access_token|refresh_token)"\s*:\s*"[A-Za-z0-9_.-]{20,}"', text),
                'credential-like value: '+name)
        require(str(Path.home())+'/' not in text and str(ROOT) not in text, 'local path: '+name)
    return data


require(git('rev-parse', 'HEAD').decode().strip() == BASE, 'wrong baseline')
require(git('branch', '--show-current').decode().strip() == 't02-macos-windows', 'wrong branch')
subprocess.run(['node', str(DEST/'check.cjs'), 'run.AjTvHC'], stdout=subprocess.DEVNULL, check=True)
subprocess.run(['node', str(DEST/'recheck/regression.cjs')], stdout=subprocess.DEVNULL, check=True)
inputs = (DEST/'recheck/inputs.sha256').read_text(encoding='utf8').splitlines()
paths = {row[66:] for row in inputs}
require(len(paths) == 259, 'reverify changed input set')
paths.update(['.gitignore', 'LICENSE.txt', 'README.md', 'docs/platform/OS-08.md',
              'docs/platform/compatibility.md', 'docs/platform/rollback.md'])
working = {f.decode() for f in git('ls-files','-co','--exclude-standard','-z').split(b'\0') if f}
require(working == {p for p in paths if not p.startswith('验证/')}, 'worktree differs from verified inventory')
# Include the exact offline test inputs needed by compare.cjs, never application logs.
paths.update(['验证/OS-01/compare.ZYAaCO/base.tap','验证/OS-01/read.nUcGXz/base.tests'])
paths.update('验证/OS-06-macos/check.Y6Jyki/'+n for n in
             ['current-runtime.tests','current-scheduling.tests','clients.tests','dock.tests',
              'current-runtime.observed','current-scheduling.observed','harness.sha256','unchanged.sha256'])
paths.update('验证/OS-07-macos/check.9mxtuH/'+batch+'.'+suffix
             for batch in ('legacy','platform','darwin','windows') for suffix in ('jsonl','tap'))
paths.update(str(DEST/'recheck'/n) for n in ['comparison.json','regression.cjs','regression.txt',
                                            'inputs.sha256','test-source.sha256'])
paths.update('验证/OS-07-macos/check.9mxtuH/'+n for n in
             ['baseline-158.tsv','coverage.tsv','comparison.json','summary.json','test-source.sha256'])
paths.update('验证/OS-07-macos/check.'+n+'/summary.json' for n in ['V8TYSU','4yC1j5','BoDUj0'])
paths.update(str(DEST/n) for n in ['check.cjs','pack.py','verify-macos.sh','integration.json',
                                  'examples.json','coverage.tsv','dock-checks.txt','findings.txt'])
paths.update(str(DEST/'run.AjTvHC'/n) for n in ['inputs.sha256','summary.json','coverage.tsv','baseline-158.tsv',
                                               'mixed.jsonl','legacy.jsonl','platform.jsonl','darwin.jsonl','windows.jsonl'])
paths.update(str(DEST/'run.AjTvHC/windows-host'/n) for n in
             ['chain.json','common.tap','regression.tap','resilience.tap','windows-clients-installation.tap',
              'windows-contract.tap','windows-runtime.tap'])
base = {}
for row in git('ls-tree','-r','-z',BASE).split(b'\0'):
    if not row:
        continue
    meta, raw = row.split(b'\t',1)
    mode, kind, oid = meta.decode().split()
    require(kind == 'blob', 'non-file in baseline')
    base[raw.decode()] = (mode, digest(git('cat-file','blob',oid)))
require(set(base) <= paths, 'missing original file')
records = ['status\tmode\tbytes\tbase_sha256\tsha256\tpath']
payload = {}
counts = Counter()
for name in sorted(paths):
    data = content(name)
    mode = '100755' if Path(name).stat().st_mode & 0o111 else '100644'
    before, old = base.get(name, ('',''))
    status = 'A' if not old else ('=' if (before,old) == (mode,digest(data)) else 'M')
    counts[status] += 1
    records.append('\t'.join([status,mode,str(len(data)),old,digest(data),name]))
    payload[name] = data
for row in inputs:
    require(digest(payload[row[66:]]) == row[:64], 'drift after verification: '+row[66:])
for fname in sorted(p for p in payload if p.endswith('/manifest.sha256')):
    for line in payload[fname].decode().splitlines():
        require(digest(payload[line[66:]]) == line[:64], 'incomplete upstream manifest: '+fname)
index = str(DEST/'delivery.tsv')
sums = str(DEST/'files.sha256')
payload[index] = ('\n'.join(records)+'\n').encode()
payload[sums] = ''.join(digest(payload[n])+'  '+n+'\n' for n in sorted(payload)).encode()
Path(index).write_bytes(payload[index])
Path(sums).write_bytes(payload[sums])
archive = DEST/NAME
with zipfile.ZipFile(archive,'w',compression=zipfile.ZIP_DEFLATED) as z:
    for n in sorted(payload):
        info = zipfile.ZipInfo('platform-core/'+n, (2026,12,17,0,0,0))
        info.create_system = 3
        info.external_attr = (stat.S_IFREG | (0o755 if Path(n).stat().st_mode & 0o111 else 0o644)) << 16
        z.writestr(info,payload[n],compress_type=zipfile.ZIP_DEFLATED)
with zipfile.ZipFile(archive) as z:
    require(z.testzip() is None and len(z.infolist()) == len(payload), 'ZIP integrity')
    for n, data in payload.items():
        require(z.read('platform-core/'+n) == data, n)
sha = digest(archive.read_bytes())
(DEST/(NAME+'.sha256')).write_text(sha+'  '+str(archive)+'\n',encoding='utf8')
print('base',len(base),'payload',len(paths),'entries',len(payload),dict(counts))
print(sha,archive)
