"""Build the single Cloudflare module from a fixed, dependency-ordered ESM graph."""
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1] / 'cloudflare' / 'ecoflow'
ORDER = ('actual.mjs','provider.mjs','readings.mjs','notifications.mjs','worker.mjs')


def bundle():
    modules = {}
    parts = []
    for name in ORDER:
        source = (ROOT/name).read_text(encoding='utf-8')
        def link(match):
            required = set(match[1].split(','))
            if not required <= modules.keys():
                raise ValueError('missing or unordered import')
            if any(modules[k] != match[2] for k in required):
                raise ValueError('unexpected module owner')
            return ''
        source = re.sub(r"^import \{([\w,]+)\} from '\./([\w.]+)';\n",link,source,flags=re.M)
        if re.search(r'^import\b',source,re.M):
            raise ValueError('unsupported module import')
        if name!='worker.mjs':
            names = re.findall(r'^export (?:async )?(?:function|const|class) (\w+)',source,re.M)
            for group in re.findall(r'^export \{([\w,]+)\};',source,re.M):
                names.extend(group.split(','))
            for symbol in names:
                if symbol in modules:
                    raise ValueError('duplicate module export')
                modules[symbol] = name
        source=re.sub(r"^export [{][a-zA-Z0-9_,]+[}];", "", source, flags=re.M)
        parts.append(source)
    return '\n'.join(parts)


if __name__=='__main__':
    with tempfile.TemporaryDirectory() as tmp:
        path=Path(tmp)
        (path/'worker.mjs').write_text(bundle())
        for name in ('actual.mjs','provider.mjs','worker.test.mjs'):
            (path/name).write_bytes((ROOT/name).read_bytes())
        subprocess.run(['node','--test',str(path/'worker.test.mjs')],check=True)
