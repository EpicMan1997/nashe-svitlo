"""Generate a hash-based CSP for the exact static HTML being published."""
import base64
import hashlib
import re
from pathlib import Path

POLICY_META = re.compile(r'<meta http-equiv="Content-Security-Policy" content="[^"]*">')
INLINE_SCRIPT = re.compile(r'<script\b([^>]*)>([\s\S]*?)</script\s*>', re.I)

SHELL_SCRIPTS = ("help.js", "dashboard.js", "language.js")


def assemble_html(html, root=None):
    """Keep local script sources separate and ship one self-contained dashboard."""
    root = root or Path(__file__).resolve().parents[1] / "site"
    for name in SHELL_SCRIPTS:
        tag = f'<script src="./{name}"></script>'
        if tag not in html:
            continue
        body = (root / name).read_text(encoding="utf-8")
        if html.count(tag) != 1 or "</script" in body.lower():
            raise ValueError(f"Unsafe or duplicate script: {name}")
        html = html.replace(tag, f"<script>{body}</script>")
    return html


def harden_html(html):
    html = assemble_html(html)
    html = POLICY_META.sub("", html)
    hashes = []
    for attributes, body in INLINE_SCRIPT.findall(html):
        if re.search(r'\bsrc\s*=', attributes, re.I):
            continue
        # HTML normalizes line endings before CSP hashing.
        body = body.replace("\r\n", "\n").replace("\r", "\n")
        digest = base64.b64encode(hashlib.sha256(body.encode("utf-8")).digest()).decode("ascii")
        hashes.append("'sha256-" + digest + "'")
    if not hashes:
        raise ValueError("No inline scripts found; inspect app shell")
    policy = "; ".join((
        "default-src 'none'",
        "script-src 'self' " + " ".join(hashes),
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self'",
        "connect-src 'self' https://raw.githubusercontent.com https://nashe-svitlo-ecoflow.ssolovko.workers.dev",
        "worker-src 'self'",
        "manifest-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
    ))
    marker = '<meta charset="utf-8">'
    if html.count(marker) != 1:
        raise ValueError("Unexpected HTML charset declaration")
    return html.replace(marker, marker + '<meta http-equiv="Content-Security-Policy" content="' + policy + '">', 1)

# Keep source documentation in Git and line numbers in the published CSS.
# Only whole comment lines qualify. Leave license banners and inline tokens intact.
COMMENT_LINE = re.compile(r"^[ \t]*/\*(?![!])(?:(?!\*/)[^\n])*\*/[ \t]*$", re.M)


def published_css(css):
    if "\\\n" in css or css.count("/*") != css.count("*/"):
        return css
    return COMMENT_LINE.sub("", css)


def prepare_css(root):
    path = root / "ecoflow.css"
    css = path.read_text(encoding="utf-8")
    result = published_css(css)
    path.write_text(result, encoding="utf-8")
    return css, result


def main():
    prepare_css(Path("site"))
    path = Path("site/index.html")
    path.write_text(harden_html(path.read_text(encoding="utf-8")), encoding="utf-8")
    print("Generated CSP from exact inline script content")

if __name__ == "__main__":
    main()
