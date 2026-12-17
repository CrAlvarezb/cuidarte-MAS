"""Pruebas de interfaz de la iteración EFT (Playwright + axe-core).

Cubre usabilidad/accesibilidad (3.1.1, NFR-USAB), compatibilidad (NFR-COMPAT) y
flujos de la interfaz (NFR-USAB-4, criterio de RF-3.3). Deja resultados en
evidencia/ui-resultados.json y capturas en img/ui/.
Uso: python3 ui_tests.py <ruta axe.min.js>
"""
import json
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE = "http://localhost:3333"
ROOT = Path(__file__).parent
SHOTS = ROOT / "img" / "ui"
SHOTS.mkdir(parents=True, exist_ok=True)
AXE = Path(sys.argv[1]).read_text()
CRED = {"admin": "admin", "medico": "medico", "paciente": "paciente"}
res = {"casos": {}, "axe": {}, "fuentes": {}, "tactil": {}, "compat": {}, "responsive": {}}


def caso(cid, req, nombre, ok, detalle):
    res["casos"][cid] = {"req": req, "nombre": nombre, "ok": bool(ok), "detalle": detalle}
    print(("✔" if ok else "✖"), cid, nombre, "→", detalle)


def cerrar_dialogos(page):
    for _ in range(2):
        btn = page.locator("[role=dialog]:visible button:has-text('Cerrar')")
        if btn.count() and btn.first.is_visible():
            btn.first.click()
            page.wait_for_timeout(300)


def login(page, rol):
    page.goto(f"{BASE}/login")
    page.wait_for_selector("#nombre_usuario")
    cerrar_dialogos(page)
    page.fill("#nombre_usuario", rol)
    page.fill("#password", CRED[rol])
    page.click("[data-testid=button-login]")
    page.wait_for_url("**/home", timeout=15000)
    page.wait_for_timeout(800)


def ir(page, ruta, espera=1200):
    page.goto(f"{BASE}{ruta}")
    page.wait_for_load_state("networkidle", timeout=20000)
    page.wait_for_timeout(espera)
    cerrar_dialogos(page)


def axe(page, clave):
    page.add_script_tag(content=AXE)
    r = page.evaluate(
        """async () => {
        const r = await axe.run(document, {runOnly: {type: 'tag', values: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
        return r.violations.map(v => ({id: v.id, impact: v.impact, help: v.help, nodos: v.nodes.length,
                                       ejemplo: (v.nodes[0] && v.nodes[0].html || '').slice(0, 140)}));
    }"""
    )
    res["axe"][clave] = r
    return r


def fuentes_pequenas(page, clave):
    r = page.evaluate(
        """() => {
        const out = [];
        for (const el of document.querySelectorAll('body *')) {
          const txt = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join(' ').trim();
          if (!txt) continue;
          const st = getComputedStyle(el); const box = el.getBoundingClientRect();
          if (st.visibility === 'hidden' || st.display === 'none' || box.width === 0) continue;
          const px = parseFloat(st.fontSize);
          if (px < 12) out.push({px, txt: txt.slice(0, 50), tag: el.tagName.toLowerCase()});
        }
        return out;
    }"""
    )
    res["fuentes"][clave] = r
    return r


def objetivos_tactiles(page, clave):
    r = page.evaluate(
        """() => {
        const els = [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab]')];
        const vis = els.filter(e => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; });
        const chicos = vis.map(e => { const b = e.getBoundingClientRect();
            return {w: Math.round(b.width), h: Math.round(b.height), txt: (e.innerText || e.getAttribute('aria-label') || e.name || e.tagName).trim().slice(0, 40)}; })
          .filter(x => x.w < 44 || x.h < 44);
        return {total: vis.length, bajo44: chicos.length, bajo24: chicos.filter(x => x.w < 24 || x.h < 24).length, ejemplos: chicos.slice(0, 8)};
    }"""
    )
    res["tactil"][clave] = r
    return r


with sync_playwright() as p:
    ch = p.chromium.launch()

    # --- Accesibilidad, tipografía y objetivos táctiles (Chromium) ---
    paginas = [
        ("anonimo", "/login"), ("anonimo", "/registro"),
        ("paciente", "/home"), ("paciente", "/mis-resultados"),
        ("medico", "/pacientes"), ("medico", "/examenes"), ("medico", "/pacientes/nuevo"),
        ("admin", "/usuarios"), ("admin", "/auditoria"),
    ]
    sesiones = {}
    for rol, ruta in paginas:
        if rol not in sesiones:
            ctx = ch.new_context(viewport={"width": 1366, "height": 860}, locale="es-CL")
            pg = ctx.new_page()
            if rol != "anonimo":
                login(pg, rol)
            sesiones[rol] = pg
        pg = sesiones[rol]
        ir(pg, ruta, 6000 if ruta in ("/pacientes", "/examenes") else 1200)
        clave = f"{rol}{ruta}"
        axe(pg, clave)
        fuentes_pequenas(pg, clave)
        pg.screenshot(path=str(SHOTS / f"{rol}{ruta.replace('/', '_')}.png"))

    graves = {k: [v for v in vs if v["impact"] in ("serious", "critical")] for k, vs in res["axe"].items()}
    n_graves = sum(len(v) for v in graves.values())
    tipos = sorted({v["id"] for vs in graves.values() for v in vs})
    caso("CP-E65", "3.1.1 · NFR-USAB-1", "Sin violaciones WCAG 2.2 AA graves o críticas (axe-core, 9 pantallas)", n_graves == 0,
         f"{n_graves} violaciones graves/críticas: {', '.join(tipos) or 'ninguna'}")

    chicas = {k: v for k, v in res["fuentes"].items() if v}
    caso("CP-E66", "3.1.1 · NFR-USAB-1", "Todo el texto visible usa tipografía ≥ 12 px", not chicas,
         "; ".join(f"{k}: {len(v)} textos ({min(x['px'] for x in v):.1f} px)" for k, v in chicas.items()) or "sin textos < 12 px")

    sin_label = [v for k, vs in res["axe"].items() for v in vs if v["id"] in ("label", "aria-input-field-name", "select-name", "button-name")]
    caso("CP-E68", "3.1.1", "Formularios con etiquetas accesibles (label/ARIA) en campos y botones", not sin_label,
         f"{sum(v['nodos'] for v in sin_label)} elementos sin nombre accesible" if sin_label else "todos los campos tienen etiqueta")

    # --- Objetivos táctiles en móvil ---
    mctx = ch.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True, locale="es-CL")
    mp = mctx.new_page()
    ir(mp, "/login")
    t1 = objetivos_tactiles(mp, "movil/login")
    mp.screenshot(path=str(SHOTS / "movil_login.png"), full_page=True)
    login(mp, "paciente")
    ir(mp, "/mis-resultados")
    t2 = objetivos_tactiles(mp, "movil/mis-resultados")
    mp.screenshot(path=str(SHOTS / "movil_mis-resultados.png"), full_page=True)
    tot44 = t1["bajo44"] + t2["bajo44"]
    caso("CP-E67", "3.1.1 · NFR-USAB-1", "Controles táctiles de al menos 44×44 px en móvil (adultos mayores)", tot44 == 0,
         f"{tot44} de {t1['total'] + t2['total']} controles bajo 44 px ({t1['bajo24'] + t2['bajo24']} bajo 24 px)")
    mctx.close()

    # --- Navegación por teclado ---
    kctx = ch.new_context(viewport={"width": 1366, "height": 860})
    kp = kctx.new_page()
    kp.goto(f"{BASE}/login")
    kp.wait_for_selector("#nombre_usuario")
    cerrar_dialogos(kp)
    kp.locator("body").click(position={"x": 5, "y": 5})
    foco = []
    for _ in range(8):
        kp.keyboard.press("Tab")
        foco.append(kp.evaluate("document.activeElement && (document.activeElement.id || document.activeElement.dataset.testid || document.activeElement.tagName)"))
        if foco[-1] == "nombre_usuario":
            break
    ok_kb = False
    if foco and foco[-1] == "nombre_usuario":
        kp.keyboard.type("medico")
        kp.keyboard.press("Tab")
        kp.keyboard.type("medico")
        kp.keyboard.press("Enter")
        try:
            kp.wait_for_url("**/home", timeout=10000)
            ok_kb = True
        except Exception:
            pass
    caso("CP-E69", "3.1.1", "Inicio de sesión completo solo con teclado (Tab + Enter)", ok_kb,
         f"{len(foco)} tabulaciones hasta el usuario; {'llega a /home' if ok_kb else 'no completa el flujo'}")
    kctx.close()

    # --- Mensajes de error amigables ---
    ectx = ch.new_context(viewport={"width": 1366, "height": 860})
    ep = ectx.new_page()
    ep.goto(f"{BASE}/login")
    ep.wait_for_selector("#nombre_usuario")
    cerrar_dialogos(ep)
    ep.fill("#nombre_usuario", "medico")
    ep.fill("#password", "incorrecta")
    ep.click("[data-testid=button-login]")
    ep.wait_for_timeout(1500)
    msg = ep.locator("text=Credenciales inválidas")
    ok_msg = msg.count() > 0
    ep.screenshot(path=str(SHOTS / "error_login.png"))
    caso("CP-E74", "NFR-USAB-3", "Mensaje de error comprensible al fallar el login", ok_msg,
         "muestra «Credenciales inválidas»" if ok_msg else "sin mensaje visible")
    ectx.close()

    # --- Flujo paciente → exámenes (NFR-USAB-4) y confirmación de borrado (RF-3.3) ---
    m = sesiones["medico"]
    ir(m, "/pacientes", 6000)
    fila = m.locator("table tbody tr").first
    acciones = fila.locator("button, a").evaluate_all("els => els.map(e => (e.getAttribute('aria-label') || e.title || e.innerText || '').trim())")
    tiene_ex = any("xamen" in a for a in acciones)
    m.screenshot(path=str(SHOTS / "flujo_pacientes.png"))
    caso("CP-E72", "NFR-USAB-4 · 2.2", "Desde la ficha del paciente se accede a sus exámenes (paciente → exámenes)", tiene_ex,
         f"acciones por fila: {acciones}")

    a = sesiones["admin"]
    ir(a, "/examenes", 6000)
    borrar = a.locator("[aria-label='Eliminar examen']")
    ok_conf = False
    det = "no hay exámenes para eliminar"
    if borrar.count():
        borrar.first.click()
        a.wait_for_timeout(600)
        dlg = a.locator("[role=dialog]:visible")
        ok_conf = dlg.count() > 0
        det = dlg.first.inner_text().replace("\n", " ")[:120] if ok_conf else "elimina sin confirmar"
        a.screenshot(path=str(SHOTS / "confirmar_borrado.png"))
        cancel = a.locator("[role=dialog]:visible button:has-text('Cancelar')")
        if cancel.count():
            cancel.first.click()
    caso("CP-E73", "RF-3.3 criterio", "La interfaz pide confirmación antes de eliminar un examen", ok_conf, det)

    # --- Responsivo (NFR-COMPAT-2) ---
    vistas = {"movil": (390, 844), "tablet": (820, 1180), "escritorio": (1440, 900)}
    desbordes = []
    for nombre, (w, h) in vistas.items():
        c = ch.new_context(viewport={"width": w, "height": h}, device_scale_factor=1, locale="es-CL")
        pg = c.new_page()
        login(pg, "medico")
        for ruta in ("/home", "/pacientes"):
            ir(pg, ruta, 6000 if ruta == "/pacientes" else 1000)
            sw = pg.evaluate("[document.documentElement.scrollWidth, window.innerWidth]")
            res["responsive"][f"{nombre}{ruta}"] = sw
            if sw[0] > sw[1] + 2:
                desbordes.append(f"{nombre}{ruta} ({sw[0]}px > {sw[1]}px)")
            pg.screenshot(path=str(SHOTS / f"resp_{nombre}{ruta.replace('/', '_')}.png"))
        c.close()
    caso("CP-E71", "NFR-COMPAT-2", "Diseño responsivo sin desborde horizontal (móvil, tablet, escritorio)", not desbordes,
         "; ".join(desbordes) or "sin desborde en 3 tamaños × 2 pantallas")
    ch.close()

    # --- Navegadores (NFR-COMPAT-1) ---
    for nombre, tipo in (("Chromium (Chrome/Edge)", p.chromium), ("Firefox", p.firefox), ("WebKit (Safari)", p.webkit)):
        try:
            b = tipo.launch()
            c = b.new_context(viewport={"width": 1366, "height": 860}, locale="es-CL")
            pg = c.new_page()
            t0 = time.time()
            login(pg, "paciente")
            ir(pg, "/mis-resultados")
            pg.screenshot(path=str(SHOTS / f"nav_{tipo.name}.png"))
            res["compat"][nombre] = {"ok": True, "version": b.version, "seg": round(time.time() - t0, 1)}
            b.close()
        except Exception as e:  # noqa: BLE001
            res["compat"][nombre] = {"ok": False, "error": str(e).splitlines()[0][:160]}
    ok_nav = [k for k, v in res["compat"].items() if v["ok"]]
    caso("CP-E70", "NFR-COMPAT-1", "Login y consulta de resultados en Chromium, Firefox y WebKit", len(ok_nav) == 3,
         "; ".join(f"{k} {v.get('version', '')}: {'OK' if v['ok'] else 'no ejecutable: ' + v['error']}" for k, v in res["compat"].items()))

(ROOT / "evidencia" / "ui-resultados.json").write_text(json.dumps(res, ensure_ascii=False, indent=1))
print("listo")
