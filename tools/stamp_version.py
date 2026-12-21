"""Stamp a version on every page's scripts and stylesheet, so browsers never mix old and new files.

Each page gets an import map that points every js/*.js module at js/<name>.js?v=<version>, and its
<script src> and stylesheet links get the same ?v=. Run after changing any js/ or css/ file:

    python3 tools/stamp_version.py            # version = current date and time
    python3 tools/stamp_version.py 20261221a  # or a version of your choosing
"""
import json, pathlib, re, sys, time

root = pathlib.Path(__file__).resolve().parent.parent
version = sys.argv[1] if len(sys.argv) > 1 else time.strftime('%Y%m%d%H%M')
modules = sorted(p.name for p in (root / 'js').glob('*.js'))
EXTRA = {  # other import map entries pages need (three.js for the viewer)
    'view.html': {
        'three': 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js',
        'three/addons/': 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/',
    },
}
MAP_RE = re.compile(r'\n?[ \t]*<script type="importmap">.*?</script>', re.S)

for page in sorted(root.glob('*.html')):
    html = page.read_text()
    imports = dict(EXTRA.get(page.name, {}))
    imports.update({f'./js/{m}': f'./js/{m}?v={version}' for m in modules})
    block = '  <script type="importmap">\n' + '\n'.join(
        '    ' + line for line in json.dumps({'imports': imports}, indent=2, ensure_ascii=False).splitlines()) + '\n  </script>'
    html = MAP_RE.sub('', html)
    # The import map must come before any module script: right after the stylesheet link.
    html = re.sub(r'(<link rel="stylesheet" href="css/style\.css[^"]*">)', lambda m: m.group(1) + '\n' + block, html, count=1)
    html = re.sub(r'(href="css/style\.css)(\?v=[^"]*)?"', rf'\1?v={version}"', html)
    html = re.sub(r'(src="js/[\w-]+\.js)(\?v=[^"]*)?"', rf'\1?v={version}"', html)
    page.write_text(html)
    print(page.name, 'ok')
print('version', version)
