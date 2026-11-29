#!/usr/bin/env python3
"""Installe la surcouche AI OS dans la page noVNC (idempotent, sans doublon)."""
import re

js = open("/usr/share/novnc/aios-overlay.js", encoding="utf-8").read()
p = "/usr/share/novnc/vnc.html"
h = open(p, encoding="utf-8").read()
if "<meta charset" not in h.lower():
    h = h.replace("<head>", '<head><meta charset="utf-8">', 1)
h = re.sub(r"<!--aios-overlay-->.*?<!--/aios-overlay-->", "", h, flags=re.S)
h = h.replace("<script src=aios-overlay.js></script>", "")

# Garde-fou : si les assets noVNC ont été détournés (302 faute de cookie
# d'autorisation), on repart par le vrai passage par '/' qui pose le cookie.
heal = r"""<script id="aios-heal">
(function () {
  if (/[?&](iashoot|iacheck|aiostest)=/.test(location.search)) return; // banc de test : jamais de heal
  var m = /[?&]s=([^&]+)/.exec(location.search);
  if (!m) return;
  var sig = decodeURIComponent(m[1]);
  function heal() {
    try {
      var n = Number(sessionStorage.getItem('aios.heals') || 0);
      if (n >= 2) return; // pas de boucle infinie
      sessionStorage.setItem('aios.heals', String(n + 1));
      sessionStorage.removeItem('aios.hop');
    } catch (e) {}
    location.replace('/mobile.html?s=' + encodeURIComponent(sig) + '&v=' + Date.now());
  }
  function check(depth) {
    if (window.__aiosUI) return; // noVNC monté : tout va bien
    var l = document.querySelector('link[href*="base.css"]');
    if (depth < 3) return setTimeout(function () { check(depth + 1); }, 2000);
    if (l && l.sheet) return heal(); // CSS ok mais noVNC jamais monté
    heal(); // pas de CSS : les assets ont été détournés
  }
  setTimeout(function () { check(0); }, 2500);
})();
</script>"""

h = h.replace(
    "</body>",
    "<!--aios-overlay-->\n<script type=\"module\">import UI from \"./app/ui.js\";"
    " import { clientToElement } from \"./core/util/element.js\";"
    " window.__aiosUI = UI; window.__aiosC2E = clientToElement;</script>\n<script>\n"
    + js + "\n</script>\n" + heal + "\n<!--/aios-overlay-->\n</body>",
)
open(p, "w", encoding="utf-8").write(h)
print("surcouche injectée dans", p)
