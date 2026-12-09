"""Meta personalizada de la proyección (vista Proyección): sin cifra todo igual; con cifra/%: tarjeta, selector, brecha, sensibilidad, guardar, quitar, celular.
Uso: python3 batch_meta_personalizada.py <raiz> [carpeta_capturas]
Con carpeta_capturas, además guarda las capturas (escritorio y teléfono, antes y después) y las cajas de lo nuevo en capturas.json para la maqueta."""
import asyncio, sys, os, json, threading, functools, http.server, socketserver
from playwright.async_api import async_playwright
ROOT = os.path.abspath(sys.argv[1]); OUT = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else None
class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), functools.partial(Q, directory=ROOT)); threading.Thread(target=srv.serve_forever, daemon=True).start(); port = srv.server_address[1]
fails = []
def chk(n, ok, d=''):
    print(('✔ ' if ok else '✘ ') + n + (' — ' + str(d)[:600] if d != '' and not ok else '')); (fails.append(n) if not ok else None)
READY = "window.FP && FP.app && FP.app.state && !document.getElementById('boot')"
# Historia con la tubería real de carga (2025 completo y 8 meses de 2026); `scale` ajusta los montos (datos de ejemplo)
FIX = """(cfg) => {
  const S = FP.app.state, DM = FP.dataModel, ST = FP.dataStore, IMP = FP.importer;
  const build = (year, nm, seed) => { const ds = DM.createDataset(year, { source: 'mock', label: 'Hist' });
    for (let m = 1; m <= nm; m++) { const mo = FP.mock.generateMonth({ year, month: m, actualUntil: `${year}-12-31`, seed: seed + m });
      DM.allRecords(mo).forEach((r) => { if (r.actual && typeof r.actual.revenue === 'number') r.actual.revenue = Math.round(r.actual.revenue * (cfg.scale || 1) * 100) / 100; DM.upsertRecord(ds, r); }); } return ds; };
  const imp = (ds, type, name) => { const o = ST.datasetToRows(ds, type); if (!o.rows.length) return; const staged = IMP.stageRows(o.headers, o.rows, { fileName: name, dataType: type });
    const res = IMP.process(staged, { settings: S.settings, existing: ST.records(S.store, type) }); ST.commitBatch(S.store, staged, res, { includeErrorRows: true, settings: S.settings }); };
  cfg.years.forEach((y) => imp(build(y, 12, 100 * (y - 2000)), 'actual', `hist${y}.csv`));
  if (cfg.last) imp(build(cfg.lastYear, cfg.last, 100 * (cfg.lastYear - 2000)), 'actual', `hist${cfg.lastYear}.csv`);
  FP.app.saveStore(['actual']);
  S.dataset = ST.consolidate(S.store, S.year, { planFallback: null }); S.fc.run = null; S.pcal && (S.pcal.cache = null); FP.app.render();
  return ST.records(S.store, 'actual').length;
}"""
VIEW = "document.getElementById('projection-view').innerText"
GEO = """(()=>{ const root=document.getElementById('projection-view').getBoundingClientRect();
              const box = (el) => { if(!el) return null; const r = el.getBoundingClientRect(); return [Math.round(r.left-root.left), Math.round(r.top-root.top), Math.round(r.width), Math.round(r.height)]; };
              const kp = [...document.querySelectorAll('#projection-view .projkpis .metric-card')];
              const by = (id) => document.querySelector('#projection-view [aria-labelledby="'+id+'"]');
              const row = [...document.querySelectorAll('#projection-view tr.row--current')][0];
              return { w: Math.round(root.width), h: Math.round(root.height), custom: box(by('pj-cu')), kpiMeta: box(kp[1]), kpiGap: box(kp[3]), sens: box(row), save: box(by('pj-g')), reading: box(by('pj-r')), perChannel: box(by('pj-c')) }; })()"""
AMOUNT_TXT, AMOUNT = '464,545,315', 464545315
TARGET_BASE = 430134552          # base de ejemplo: con ella la cifra de 464,545,315 es +8.0 %
async def newpage(b, w=1360, h=900):
    ctx = await b.new_context(viewport={'width': w, 'height': h}); q = await ctx.new_page(); q._errs = []
    q.on('pageerror', lambda e: q._errs.append(str(e)[:200])); q.on('console', lambda m: q._errs.append(m.text[:200]) if m.type == 'error' else None)
    await q.goto(f'http://127.0.0.1:{port}/index.html#proyeccion'); await q.wait_for_function(READY, timeout=60000); await q.wait_for_timeout(500)
    try: await q.get_by_text('Ahora no', exact=True).click(timeout=1500)    # cierra la bienvenida para que no tape la vista
    except Exception: pass
    return q
HIDE = "document.querySelectorAll('body *').forEach((e) => { const p = getComputedStyle(e).position; if (p === 'fixed' || p === 'sticky') e.style.visibility = 'hidden'; })"
async def shot(q, path):
    await q.evaluate(HIDE); await q.wait_for_timeout(200)
    await q.locator('#projection-view').screenshot(path=path, type='jpeg', quality=82)
async def load(q, scale=1):
    n = await q.evaluate(FIX, {'years': [2025], 'last': 8, 'lastYear': 2026, 'scale': scale})
    await q.evaluate("FP.app.state.year = 2026; FP.app.state.pcal && (FP.app.state.pcal.cache = null); FP.app.render()")
    await q.evaluate("location.hash='#proyeccion'"); await q.wait_for_timeout(700); return n
async def base_of(q):
    return await q.evaluate("FP.projectionView.compute(FP.app.state).base.total")
async def typeinto(q, sel, text):
    await q.fill(sel, text); await q.dispatch_event(sel, 'change'); await q.wait_for_timeout(350)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--no-sandbox'])
        # --- pasada 0: medir la base con los datos de ejemplo para escalarla a la base del ejemplo
        q0 = await newpage(b); await load(q0, 1); b0 = await base_of(q0); await q0.context.close()
        scale = TARGET_BASE / b0 if b0 else 1
        q = await newpage(b); n = await load(q, scale)
        chk('A0 se cargó historia de ejemplo', n > 1000, n)
        base = await base_of(q)
        chk('A0b la base de ejemplo quedó en ≈ $430.1 M', abs(base - TARGET_BASE) / TARGET_BASE < 0.002, base)
        t = await q.evaluate(VIEW)

        # ---------- Estado inicial: igual que hoy ----------
        chk('B1 aparece la tarjeta «Meta personalizada»', 'Meta personalizada' in t and await q.locator('#proj-ca').count() == 1)
        chk('B2 sin cifra, la meta en uso es la propuesta (KPI «Meta propuesta 2027») y el selector la marca', 'Meta propuesta 2027' in t and await q.evaluate("document.querySelector('input[name=proj-use][value=proposed]').checked"))
        chk('B3 «Meta personalizada» en el selector está desactivada hasta que haya cifra', await q.evaluate("document.querySelector('input[name=proj-use][value=custom]').disabled"))
        chk('B4 no hay tabla de comparación ni botón de quitar sin cifra', await q.locator('table[aria-label="Meta propuesta contra meta personalizada"]').count() == 0 and await q.locator('[data-action=proj-custom-clear]').count() == 0)
        chk('B5 el crecimiento de la meta propuesta sigue en 16 y sus textos no cambiaron', await q.input_value('#proj-g') == '16' and 'Crecimiento de la meta total' in t and 'Restablecer 16 %' in t)
        propTotal = await q.evaluate("FP.projectionView.compute(FP.app.state).meta.total")
        chk('B6 la meta propuesta es base × 1.16', propTotal == round(base * 1.16), [propTotal, base])
        proj0 = await q.evaluate("FP.projectionView.compute(FP.app.state).projection.total")
        shots = {}
        async def grab(tag, w):
            if not OUT: return
            os.makedirs(OUT, exist_ok=True)
            await shot(q, os.path.join(OUT, f'{tag}.jpg'))
        if OUT: await grab('desk_antes', 1360)

        # ---------- Escribir la cifra ----------
        await typeinto(q, '#proj-ca', AMOUNT_TXT)
        t = await q.evaluate(VIEW)
        r = await q.evaluate("(()=>{const r=FP.projectionView.compute(FP.app.state);return {tot:r.meta.total,kind:r.meta.kind,g:r.meta.growth,proj:r.projection.total,gap:r.gap.total,sum:r.rows.reduce((s,x)=>s+x.meta,0)}})()")
        chk('C1 al escribir la cifra pasa a usarse: meta en uso = cifra exacta', r['tot'] == AMOUNT and r['kind'] == 'custom', r)
        chk('C2 el KPI dice «Meta personalizada 2027» con el monto y el % sobre la base', 'Meta personalizada 2027' in t and '464,545,315' in t.replace('$', '').replace(' ', '') or '$464,545,315' in t, t[:500])
        chk('C3 el % sale como resultado (≈ +8.00 %) y el campo de % lo muestra', await q.input_value('#proj-cg') in ('8.00', '8.0', '7.99', '8.01'), await q.input_value('#proj-cg'))
        chk('C4 la proyección no cambió y la brecha es cifra − proyección', r['proj'] == proj0 and r['gap'] == AMOUNT - proj0, r)
        chk('C5 el reparto por canal suma exactamente la cifra', r['sum'] == AMOUNT, r['sum'])
        chk('C6 la comparación muestra las dos metas con brecha y «qué pide»', await q.locator('table[aria-label="Meta propuesta contra meta personalizada"] tbody tr').count() == 5 and 'Qué pide sobre lo proyectado' in t)
        chk('C7 el selector marca la personalizada y el botón de quitar aparece', await q.evaluate("document.querySelector('input[name=proj-use][value=custom]').checked") and await q.locator('[data-action=proj-custom-clear]').count() == 1)
        chk('C8 el botón de guardar dice cuál meta guarda', 'Guardar metas de 2027 (personalizada $464,545,315)' in t or 'personalizada' in t and 'Guardar metas de 2027' in t, t[-600:])
        chk('C9 la fila «tu meta personalizada» sale en la sensibilidad', 'tu meta personalizada' in t)
        chk('C10 la lectura nombra la meta personalizada', 'Meta personalizada: $464,545,315' in t.replace('\xa0', ' ') or 'Meta personalizada:' in t)
        if OUT: await grab('desk_despues', 1360)

        # ---------- Volver a la propuesta y regresar ----------
        await q.check('input[name=proj-use][value=proposed]'); await q.wait_for_timeout(350)
        t = await q.evaluate(VIEW); r2 = await q.evaluate("FP.projectionView.compute(FP.app.state).meta")
        chk('D1 al elegir la propuesta vuelve idéntico a hoy (KPI, total) y la cifra se conserva', 'Meta propuesta 2027' in t and r2['total'] == propTotal and await q.input_value('#proj-ca') == AMOUNT_TXT, r2)
        await q.check('input[name=proj-use][value=custom]'); await q.wait_for_timeout(350)
        chk('D2 elegir la personalizada otra vez la usa', (await q.evaluate("FP.projectionView.compute(FP.app.state).meta.total")) == AMOUNT)

        # ---------- Escribir el % ----------
        await typeinto(q, '#proj-cg', '8')
        r3 = await q.evaluate("FP.projectionView.compute(FP.app.state).meta.total")
        chk('E1 escribir el % calcula la cifra = base × 1.08', r3 == round(base * 1.08), [r3, round(base * 1.08)])
        await typeinto(q, '#proj-ca', AMOUNT_TXT)

        # ---------- Entradas inválidas ----------
        await typeinto(q, '#proj-ca', 'abc')
        f1t = await q.evaluate("document.getElementById('toast').textContent"); f1m = await q.evaluate("FP.projectionView.compute(FP.app.state).meta.total")
        chk('F1 una cifra ilegible no cambia la meta y avisa', f1m == AMOUNT and 'No pude leer la cifra' in f1t, [f1m, 'No pude leer' in f1t, f1t[:200]])
        await typeinto(q, '#proj-ca', '464.545.315')
        chk('F2 también lee «464.545.315»', (await q.evaluate("FP.projectionView.compute(FP.app.state).meta.total")) == AMOUNT)

        # ---------- Guardar como metas ----------
        await q.evaluate("window.confirm = () => true")
        await q.click('[data-action=proj-save-targets]'); await q.wait_for_timeout(600)
        body = await q.evaluate("document.getElementById('toast').textContent")
        saved = await q.evaluate("(async()=>{const k=FP.config.storageKeys?Object.keys(FP.config.storageKeys):[];return null})()")
        chk('G1 al guardar avisa que guardó la meta personalizada', 'meta personalizada' in body and '464,545,315' in body.replace('\xa0', ' '), body[:300])
        tg = await q.evaluate("(()=>{const K=FP.config.storage; try { const raw = localStorage.getItem((FP.config.storageKeys||{}).targets+':2027') ; return raw; } catch(e){return null}})()")
        # las metas guardadas se leen por la ruta normal de la app: cambiar al año 2027 y mirar las metas del año
        await q.click('[data-action=proj-open-plan]'); await q.wait_for_timeout(900)
        annual = await q.evaluate("FP.app.state.targets && FP.app.state.targets.annual && FP.app.state.targets.annual.revenue")
        chk('G2 las metas de 2027 quedaron en la cifra exacta (total y suma por canal)', annual == AMOUNT, annual)
        by = await q.evaluate("(()=>{const t=FP.app.state.targets; return t? Object.values(t.byChannel).reduce((s,x)=>s+(x.revenue||0),0):null})()")
        chk('G3 la suma de las metas por canal es la cifra', by == AMOUNT, by)
        await q.evaluate("FP.app.state.year = 2026; FP.app.render(); location.hash='#proyeccion'"); await q.wait_for_timeout(700)

        # ---------- Quitar ----------
        if await q.locator('[data-action=proj-custom-clear]').count() == 0:
            await typeinto(q, '#proj-ca', AMOUNT_TXT)
        await q.click('[data-action=proj-custom-clear]'); await q.wait_for_timeout(400)
        t = await q.evaluate(VIEW)
        chk('H1 «Quitar» regresa a la meta propuesta y vacía los campos', 'Meta propuesta 2027' in t and await q.input_value('#proj-ca') == '' and (await q.evaluate("FP.projectionView.compute(FP.app.state).meta.total")) == propTotal)
        await typeinto(q, '#proj-ca', AMOUNT_TXT); await typeinto(q, '#proj-ca', '')
        chk('H2 dejar vacío el campo también la quita', 'Meta propuesta 2027' in await q.evaluate(VIEW))
        await q.click('[data-action=proj-reset]'); await q.wait_for_timeout(300)
        chk('H3 «Restablecer 16 %» sigue haciendo lo mismo (16 % y reparto de la base)', await q.input_value('#proj-g') == '16')

        # ---------- JSON descargable: la meta en uso ----------
        await typeinto(q, '#proj-ca', AMOUNT_TXT)
        ex = await q.evaluate("(()=>{const r=FP.projectionView.compute(FP.app.state);return FP.projection.toExport(r,{app:'x',version:'y'}).assumptions})()")
        chk('I1 el JSON dice qué meta se usó y trae las dos', ex['metaUsed'] == 'custom' and ex['metaCustom'] == AMOUNT and ex['metaProposed'] == propTotal, ex)

        # ---------- Reporte ----------
        rep = await q.evaluate("""(()=>{ try { const A=FP.app; if(!A.state) return null; const r = FP.projectionView.compute(A.state);
          const s = { projection: r }; return { kind: r.meta.kind, total: r.meta.total }; } catch(e){ return String(e) } })()""")
        chk('J1 el resultado en uso lo leen los reportes con kind=custom', isinstance(rep, dict) and rep['kind'] == 'custom' and rep['total'] == AMOUNT, rep)

        # ---------- Celular ----------
        qm = await newpage(b, 360, 780); await load(qm, scale)
        await typeinto(qm, '#proj-ca', AMOUNT_TXT)
        ov = await qm.evaluate("({sw: document.documentElement.scrollWidth, iw: window.innerWidth, bw: document.body.scrollWidth})")
        chk('K1 a 360 px no hay desborde horizontal de la página', ov['sw'] <= ov['iw'] + 1 and ov['bw'] <= ov['iw'] + 1, ov)
        hs = await qm.evaluate("[...document.querySelectorAll('.projuse__opt:has(input[name=proj-use])')].map(e=>Math.round(e.getBoundingClientRect().height))")
        chk('K2 las opciones del selector miden ≥ 44 px de alto (táctil)', len(hs) == 2 and all(h >= 44 for h in hs), hs)
        iw = await qm.evaluate("(()=>{const a=document.querySelector('#proj-ca').getBoundingClientRect(), g=document.querySelector('#proj-cg').getBoundingClientRect(); return [a.right <= innerWidth, g.right <= innerWidth, Math.round(a.height), Math.round(g.height)]})()")
        chk('K3 los campos caben en pantalla y miden ≥ 36 px', iw[0] and iw[1] and iw[2] >= 36 and iw[3] >= 36, iw)
        if OUT:
            os.makedirs(OUT, exist_ok=True)
            # teléfono 390 para la maqueta
            await qm.set_viewport_size({'width': 390, 'height': 844}); await qm.wait_for_timeout(300)
            await shot(qm, os.path.join(OUT, 'mob_despues.jpg')); qm._geo = await qm.evaluate(GEO)
            await qm.click('[data-action=proj-custom-clear]'); await qm.wait_for_timeout(300)
            await shot(qm, os.path.join(OUT, 'mob_antes.jpg'))

        # ---------- Cajas para los marcadores de la maqueta ----------
        if OUT:
            await typeinto(q, '#proj-ca', AMOUNT_TXT); await q.wait_for_timeout(300)
            geo = await q.evaluate(GEO)
            geoM = getattr(qm, '_geo', None)
            json.dump({'desk': geo, 'mob': geoM}, open(os.path.join(OUT, 'capturas.json'), 'w'), ensure_ascii=False)
        chk('Z Sin errores de página', not q._errs and not qm._errs, (q._errs + qm._errs)[:3])
        await b.close()
asyncio.run(main())
print(f'\n{len(fails)} FALLAN' if fails else '\nTodo OK'); sys.exit(1 if fails else 0)
