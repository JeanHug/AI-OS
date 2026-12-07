#!/usr/bin/env python3
"""Correctifs complets :
1) api-ai-os : routes VM « copiées de l'autre VM » (files/file/fetch en exec,
   formes du démon linux-api-daemon), chemins kasm-user→aios,
   catalogue purgé des modèles Roboflow-purs.
2) agent.html : même purge du catalogue.
3) ai-os : le proxy /aiaios passe AVANT le préflight CORS (Failed to fetch).
"""
import re

# ---------------- 1. api-ai-os.js ----------------
P = '/home/user/api-ai-os.js'
s = open(P, encoding='utf-8').read()

# 1a. chemins de l'invité
n = s.count('kasm-user')
assert n >= 8, f'kasm-user: {n} occurrences'
s = s.replace('kasm-user', 'aios')
print(f'✓ chemins invité : kasm-user → aios ({n}×)')

# 1b. sémantique des chemins du démon + route files (listing structuré)
import base64
PY_LIST = '''import os, sys, json
p = sys.argv[1]
e = []
for name in sorted(os.listdir(p)):
    fp = os.path.join(p, name)
    try:
        st = os.stat(fp)
        e.append({"name": name, "size": st.st_size, "isDirectory": os.path.isdir(fp), "mtime": int(st.st_mtime)})
    except Exception:
        e.append({"name": name, "isDirectory": os.path.isdir(fp)})
print(json.dumps(e))
'''
LIST_B64 = base64.b64encode(PY_LIST.encode()).decode()
old_files = '''        if (sub === "files" && request.method === "GET") {
          const up = await vmFetch(VM_BASE + "/files?path=" + encodeURIComponent(url.searchParams.get("path") || "user"), { headers: H });
          return new Response(up.body, { status: up.status, headers: { "Content-Type": "application/json", ...corsH } });
        }'''
new_files = '''        if (sub === "files" && request.method === "GET") {
          /* Copie fidèle de l'autre VM (linux-api-daemon) : les chemins sont
             relatifs au domicile de l'invité, le listing est structuré. */
          const rp = String(url.searchParams.get("path") || "");
          const abs = rp ? (/^\\//.test(rp) ? rp : "/home/aios/" + rp.replace(/^\\/+/, "")) : "/home/aios";
          const q = "'" + abs.replace(/'/g, "'\\\\''") + "'";
          const listScript = "printf %s '" + LIST_B64 + "' | base64 -d | python3 - " + q;
          const jr = await vmExecCmd(env, listScript);
          const out = String((jr && jr.stdout) || "");
          let entries = null;
          try { entries = JSON.parse(out.trim()); } catch (e) {}
          if (!jr || !jr.ok || !Array.isArray(entries)) {
            return json({ ok: false, error: (String((jr && jr.stderr) || "").trim() || "Dossier introuvable"), path: abs }, 404);
          }
          return json({ ok: true, path: abs, entries });
        }'''
assert s.count(old_files) == 1, 'handler files introuvable'
s = s.replace(old_files, 'const LIST_B64 = "' + LIST_B64 + '";\n' + new_files)
print('✓ route files → listing structuré du démon')

# 1c. route file (lecture, hors morceaux) : formes du démon
old_read = '''          const up = await vmFetch(VM_BASE + "/files/read?path=" + encodeURIComponent(fpath) + "&format=" + fmt, { headers: H });
          return new Response(up.body, { status: up.status, headers: { "Content-Type": "application/json", ...corsH } });'''
new_read = '''          /* Copie fidèle de l'autre VM : cat / base64, formes du démon. */
          const rp2 = String(fpath || "");
          const abs2 = rp2 ? (/^\\//.test(rp2) ? rp2 : "/home/aios/" + rp2.replace(/^\\/+/, "")) : "";
          if (!abs2) return json({ ok: false, error: 'Paramètre "path" manquant.' }, 400);
          const q2 = "'" + abs2.replace(/'/g, "'\\\\''") + "'";
          const cmd2 = fmt === "base64"
            ? "base64 -w 0 " + q2 + " 2>/dev/null"
            : "cat -- " + q2;
          const jr2 = await vmExecCmd(env, cmd2);
          const out2 = String((jr2 && jr2.stdout) || "");
          if (!jr2 || !jr2.ok || (fmt === "base64" && !out2.trim())) {
            return json({ ok: false, error: "Fichier introuvable ou illisible", path: abs2 }, 404);
          }
          return json(fmt === "base64"
            ? { ok: true, path: abs2, format: "base64", content: out2.trim() }
            : { ok: true, path: abs2, content: out2 });'''
assert s.count(old_read) == 1, 'handler file read introuvable'
s = s.replace(old_read, new_read)
print('✓ route file → lecture copiée du démon (utf8/base64)')

# 1d. route fetch : voie directe par le terminal (comme le démon) au lieu du
#     premier essai dont la réponse falsifiée fausse le relais.
old_f = '''          /* Voie normale : la route dédiée du démon (cycles récents). */
          try {
            const up = await vmFetch(VM_BASE + "/fetch", {
              method: "POST",
              headers: { ...H, "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            });
            if (up.status !== 404) {
              return new Response(up.body, { status: up.status, headers: { "Content-Type": "application/json", ...corsH } });
            }
          } catch (e) {}'''
new_f = '''          /* Voie directe : le service vm-fetch de l'invité (comme l'autre VM).
             Le premier essai par /api/linux/fetch est écarté : la passerelle
             transforme ses 404 en 200 et le relais croyait à une réponse. */'''
assert s.count(old_f) == 1, 'handler fetch introuvable'
s = s.replace(old_f, new_f)
print('✓ route fetch → voie vm-fetch du démon uniquement')

# 1e. purge du catalogue embarqué (APP_HTML) : modèles Roboflow-purs
RF_ONLY = ['claude-opus-5-5', 'claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-fable-5-1',
           'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-luna', 'muse-spark-1-3']
removed = 0
for mid in RF_ONLY:
    for m in list(re.finditer(r'\{id:(\\?")' + re.escape(mid) + r'(\\?"),.*?\},', s, re.S)):
        s = s[:m.start()] + s[m.end():]
        removed += 1
    for m in list(re.finditer(r'\n\s*"' + re.escape(mid) + r'":\s*\{[^}]*\},', s)):
        s = s[:m.start()] + s[m.end():]
        removed += 1
print(f'✓ catalogue embarqué : {removed} entrées Roboflow-pures retirées')
open(P, 'w', encoding='utf-8').write(s)

# ---------------- 2. agent.html ----------------
A = '/home/user/audit/AI-OS/scripts/agent.html'
t = open(A, encoding='utf-8').read()
r2 = 0
for mid in RF_ONLY:
    for m in list(re.finditer(r'\{id:"' + re.escape(mid) + r'",.*?\},', t, re.S)):
        t = t[:m.start()] + t[m.end():]
        r2 += 1
print(f'✓ agent.html : {r2} entrées retirées')
assert r2 == 8, f'attendu 8 suppressions UI, obtenu {r2}'
open(A, 'w', encoding='utf-8').write(t)

# ---------------- 3. ai-os : CORS ----------------
W = '/home/user/audit/AI-OS/cloudflare-worker/worker.js'
w = open(W, encoding='utf-8').read()
proxy = '''    // 1b. Passerelle vers le clone api-ai-os (agent IA projet AI OS) : le
    //     routage workers.dev des workers neufs étant indisponible, le clone
    //     est publié ici sous /aiaios/* via une liaison de service.
    if (url.pathname === "/aiaios" || url.pathname.startsWith("/aiaios/")) {
      const rest = url.pathname.slice("/aiaios".length) || "/";
      const target = "https://api-ai-os.hugdu77777.workers.dev" + rest + url.search;
      const rq = new Request(target, request);
      const r = env.AIOSAPI ? await env.AIOSAPI.fetch(rq) : await fetch(target, rq);
      const h = new Headers(r.headers);
      h.set("Access-Control-Allow-Origin", "*");
      return new Response(r.body, { status: r.status, headers: h });
    }

'''
# retirer le bloc de sa position actuelle (après corsHeaders)
assert w.count(proxy) == 1, 'bloc proxy introuvable'
w = w.replace(proxy, '')
# l'insérer juste après la création de url, AVANT le préflight OPTIONS
anchor = '''    const url = new URL(request.url);

    // 1. Gestion des requêtes CORS pre-flight'''
assert w.count(anchor) == 1, 'ancre OPTIONS introuvable'
w = w.replace(anchor, '''    const url = new URL(request.url);

''' + proxy + '''    // 1. Gestion des requêtes CORS pre-flight''')
open(W, 'w', encoding='utf-8').write(w)
print('✓ worker ai-os : proxy /aiaios avant le préflight CORS')
print('\nTous les correctifs sont écrits.')
