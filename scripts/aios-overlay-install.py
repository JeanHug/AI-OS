#!/usr/bin/env python3
"""Installe la surcouche AI OS dans la page noVNC (idempotent, sans doublon)."""
import re

js = open("/usr/share/novnc/aios-overlay.js", encoding="utf-8").read()
p = "/usr/share/novnc/vnc.html"
h = open(p, encoding="utf-8").read()
if "<meta charset" not in h.lower():
    h = h.replace("<head>", "<head><meta charset=\"utf-8\">", 1)
h = re.sub(r"<!--aios-overlay-->.*?<!--/aios-overlay-->", "", h, flags=re.S)
h = h.replace("<script src=aios-overlay.js></script>", "")
h = h.replace(
    "</body>",
    "<!--aios-overlay-->\n<script type=\"module\">import UI from \"./app/ui.js\";"
    " import { clientToElement } from \"./core/util/element.js\";"
    " window.__aiosUI = UI; window.__aiosC2E = clientToElement;</script>\n<script>\n"
    + js + "\n</script>\n<!--/aios-overlay-->\n</body>",
)
open(p, "w", encoding="utf-8").write(h)
print("surcouche injectée dans", p)
