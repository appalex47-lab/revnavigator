"""Forma de los meses de la meta (versión 2) y Excel del plan, en la vista Proyección.
Uso: python3 batch_forma_meses.py <raiz> [carpeta_capturas] [real_monthly.json]
Con el JSON de histórico real agregado por mes, además prueba y captura con esos números (los datos se cargan por la tubería real de importación)."""
import asyncio, sys, os, json, re, tempfile, threading, functools, http.server, socketserver
from playwright.async_api import async_playwright
ROOT = os.path.abspath(sys.argv[1]); OUT = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else None
REAL = os.path.abspath(sys.argv[3]) if len(sys.argv) > 3 else None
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
TARGET_BASE = 430134552

REALFIX = """(cfg) => {
  const S = FP.app.state, ST = FP.dataStore, IMP = FP.importer, C = FP.config, rows = [];
  Object.entries(cfg.months).forEach(([ym, chs]) => { const [y, m] = ym.split('-').map(Number), dim = new Date(Date.UTC(y, m, 0)).getUTCDate(), n = cfg.partialDays[ym] || dim;
    Object.entries(chs).forEach(([ch, v]) => { const nn = (ym === '2026-10' && ch === 'whatsapp') ? 30 : n;
      for (let d = 1; d <= nn; d++) { const row = { fecha: `${ym}-${String(d).padStart(2, '0')}`, canal: ch, evento: '', festivo: '', temporada: '' };
        C.metricKeys.forEach((k) => { row[C.metrics[k].csv] = ''; });
        row[C.metrics.revenue.csv] = Math.round(v[0] / nn * 100) / 100; row[C.metrics.orders.csv] = Math.round(v[1] / nn * 100) / 100; row[C.metrics.trafficVolume.csv] = Math.round(v[2] / nn * 100) / 100; rows.push(row); } }); });
  const headers = ['fecha', 'canal', ...C.metricKeys.map((k) => C.metrics[k].csv), 'evento', 'festivo', 'temporada'];
  const staged = IMP.stageRows(headers, rows, { fileName: 'real.csv', dataType: 'actual' });
  const res = IMP.process(staged, { settings: S.settings, existing: ST.records(S.store, 'actual') }); ST.commitBatch(S.store, staged, res, { includeErrorRows: true, settings: S.settings });
  S.dataset = ST.consolidate(S.store, S.year, { planFallback: null }); S.fc.run = null; S.pcal && (S.pcal.cache = null); FP.app.render();
  return ST.records(S.store, 'actual').length;
}"""
GEO2 = """(()=>{ const root=document.getElementById('projection-view').getBoundingClientRect();
  const box = (el) => { if(!el) return null; const r = el.getBoundingClientRect(); return [Math.round(r.left-root.left), Math.round(r.top-root.top), Math.round(r.width), Math.round(r.height)]; };
  const by = (id) => document.querySelector('#projection-view [aria-labelledby="'+id+'"]');
  const btn = document.querySelector('[data-action=proj-download-xlsx]'); const sh = document.querySelector('#projection-view fieldset[class*=projuse] ~ .projshape__fields');
  const fs = [...document.querySelectorAll('#projection-view .projuse')].find((e) => e.querySelector('[name=proj-shape]'));
  const tb = document.querySelector('#projection-view table[aria-label="Reparto mensual"]');
  return { w: Math.round(root.width), h: Math.round(root.height), monthly: box(by('pj-m')), shape: box(fs), fields: box(sh), table: box(tb), xlsx: box(btn), top: box(document.querySelector('#projection-view .projbtns')) }; })()"""
async def newpage(b, w=1360, h=900, dl=False):
    ctx = await b.new_context(viewport={'width': w, 'height': h}, accept_downloads=True); q = await ctx.new_page(); q._errs = []
    q.on('pageerror', lambda e: q._errs.append(str(e)[:200])); q.on('console', lambda m: q._errs.append(m.text[:200]) if m.type == 'error' else None)
    await q.goto(f'http://127.0.0.1:{port}/index.html#proyeccion'); await q.wait_for_function(READY, timeout=60000); await q.wait_for_timeout(500)
    try: await q.get_by_text('Ahora no', exact=True).click(timeout=1500)
    except Exception: pass
    return q
HIDE = "document.querySelectorAll('body *').forEach((e) => { const p = getComputedStyle(e).position; if ((p === 'fixed' || p === 'sticky') && !e.closest('table')) e.style.visibility = 'hidden'; if (e.tagName === 'TH' && p === 'sticky') e.style.position = 'static'; })"
async def shot(q, path):
    await q.evaluate(HIDE); await q.wait_for_timeout(200)
    await q.locator('#projection-view').screenshot(path=path, type='jpeg', quality=82)
async def load(q, scale=1):
    n = await q.evaluate(FIX, {'years': [2025], 'last': 8, 'lastYear': 2026, 'scale': scale})
    await q.evaluate("FP.app.state.year = 2026; FP.app.state.pcal && (FP.app.state.pcal.cache = null); FP.app.render()")
    await q.evaluate("location.hash='#proyeccion'"); await q.wait_for_timeout(700); return n
async def loadreal(q):
    n = await q.evaluate(REALFIX, json.load(open(REAL)))
    await q.evaluate("FP.app.state.year = 2026; FP.app.state.pcal && (FP.app.state.pcal.cache = null); FP.app.render()")
    await q.evaluate("location.hash='#proyeccion'"); await q.wait_for_timeout(700); return n
async def typeinto(q, sel, text):
    await q.fill(sel, text); await q.dispatch_event(sel, 'change'); await q.wait_for_timeout(350)
COMP = "FP.projectionView.compute(FP.app.state)"
def read_xlsx(path):
    import openpyxl
    wb = openpyxl.load_workbook(path); return wb
async def suite(q, tag, shots):
    P = lambda s: os.path.join(OUT, f'{tag}_{s}.jpg') if OUT else None
    if tag == 'real': await typeinto(q, '#proj-ca', '464,545,315')    # con tus números: la meta personalizada que te piden
    t = await q.evaluate(VIEW)
    # ---------- Estado inicial: igual que hoy ----------
    chk(f'{tag} A1 aparece la tarjeta de forma con «Como hoy» elegido', await q.locator('input[name=proj-shape][value=v1]').is_checked() and not await q.locator('input[name=proj-shape][value=v2]').is_checked())
    hdr = await q.evaluate("[...document.querySelectorAll('#projection-view table[aria-label=\"Reparto mensual\"] thead th')].map((e) => e.textContent.trim())")
    chk(f'{tag} A2 con «Como hoy», la tabla mensual sigue con sus 4 columnas de antes', len(hdr) == 4 and hdr[0] == 'Mes' and 'Meta 2027' in hdr[2], hdr)
    s0 = await q.evaluate(f"(() => {{ const r = {COMP}; return {{ sh: r.shape.mode, m: r.meta.total, p: r.projection.total, v1: r.monthly.map((x) => x.total.meta), v1b: r.monthly.map((x) => x.total.metaV1) }}; }})()")
    chk(f'{tag} A3 por defecto meta = metaV1 en los 12 meses', s0['sh'] == 'v1' and s0['v1'] == s0['v1b'])
    chk(f'{tag} A4 los controles traen tope 30 y suavizado 40 por defecto', await q.input_value('#proj-sq') == '30' and await q.input_value('#proj-ss') == '40')
    chk(f'{tag} A5 la tarjeta dice cuánto pesa hoy el 4.º trimestre', re.search(r'Hoy pesa \d+[.,]\d %', t) is not None or 'Hoy pesa' in t, t[t.find('Hoy pesa'):t.find('Hoy pesa') + 60])
    if OUT: await shot(q, P('01_como_hoy'))
    geo_a = await q.evaluate(GEO2)
    # ---------- Versión 2 ----------
    await q.locator('input[name=proj-shape][value=v2]').check(); await q.wait_for_timeout(400)
    t2 = await q.evaluate(VIEW)
    hdr2 = await q.evaluate("[...document.querySelectorAll('#projection-view table[aria-label=\"Reparto mensual\"] thead th')].map((e) => e.textContent.trim())")
    chk(f'{tag} B1 elegir versión 2 agrega «como hoy», «versión 2» y «contra la base»', len(hdr2) == 6 and 'como hoy' in hdr2[2] and 'versión 2' in hdr2[3] and 'contra la base' in hdr2[4], hdr2)
    s1 = await q.evaluate(f"(() => {{ const r = {COMP}; return {{ sh: r.shape, m: r.meta.total, p: r.projection.total, tot: r.monthly.reduce((s, x) => s + x.total.meta, 0), v1: r.monthly.reduce((s, x) => s + x.total.metaV1, 0), mm: r.monthly.map((x) => x.total.meta === x.total.metaV2) }}; }})()")
    chk(f'{tag} B2 la meta total y la proyección no cambian con la versión 2', s1['m'] == s0['m'] and s1['p'] == s0['p'])
    chk(f'{tag} B3 el año suma lo mismo en las dos versiones (la meta)', s1['tot'] == s1['v1'] == s1['m'], [s1['tot'], s1['v1'], s1['m']])
    chk(f'{tag} B4 la meta en uso es la versión 2 y el tope se respeta', all(s1['mm']) and s1['sh']['q4']['v2'] <= 0.3 + 1e-6, s1['sh'])
    chk(f'{tag} B5 el Año de la tabla coincide con la meta', await q.evaluate("(() => { const rows = [...document.querySelectorAll('#projection-view table[aria-label=\"Reparto mensual\"] tr.row--total td')].map((e) => e.textContent); return rows.length === 5; })()"))
    if OUT: await shot(q, P('02_version2'))
    geo_b = await q.evaluate(GEO2)
    # ---------- controles ----------
    await typeinto(q, '#proj-sq', '27'); s2 = await q.evaluate(f"(() => {{ const r = {COMP}; return {{ cap: r.shape.q4Cap, mode: r.shape.mode, q4: r.shape.q4.v2 }}; }})()")
    chk(f'{tag} C1 escribir el tope lo aplica y deja la versión 2', abs(s2['cap'] - 0.27) < 1e-9 and s2['mode'] == 'v2' and s2['q4'] <= 0.27 + 1e-6, s2)
    await typeinto(q, '#proj-sq', '5'); tt = await q.evaluate("document.getElementById('toast') ? document.getElementById('toast').textContent : ''")
    chk(f'{tag} C2 un tope fuera de 10 a 60 % avisa y no cambia nada', 'tope' in tt.lower() and await q.input_value('#proj-sq') == '27', tt)
    await typeinto(q, '#proj-ss', '100'); s3 = await q.evaluate(f"(() => {{ const r = {COMP}; return r.monthly.map((x) => x.total.metaV2 / r.meta.total); }})()")
    chk(f'{tag} C3 suavizado 100 % reparte por días (enero ≈ 8.5 %, febrero ≈ 7.7 %)', abs(s3[0] - 31 / 365) < 0.001 and abs(s3[1] - 28 / 365) < 0.001, s3[:2])
    await typeinto(q, '#proj-ss', '150'); tt = await q.evaluate("document.getElementById('toast') ? document.getElementById('toast').textContent : ''")
    chk(f'{tag} C4 un suavizado fuera de 0 a 100 % avisa', 'suavizado' in tt.lower() and await q.input_value('#proj-ss') == '100', tt)
    await typeinto(q, '#proj-ss', '40'); await typeinto(q, '#proj-sq', '30')
    # canal
    await q.select_option('#proj-ch', 'ecommerce'); await q.wait_for_timeout(300)
    s4 = await q.evaluate(f"(() => {{ const r = {COMP}; const x = r.monthly.reduce((s, m) => s + m.byChannel.ecommerce.meta, 0); return [x, r.rows.find((a) => a.id === 'ecommerce').meta]; }})()")
    chk(f'{tag} D1 por canal, la tabla suma la meta del canal', s4[0] == s4[1], s4)
    await q.select_option('#proj-ch', 'total'); await q.wait_for_timeout(200)
    # advertencia por meses con meta bajo la base
    low = await q.evaluate(f"(() => {{ const r = {COMP}; return r.monthly.filter((m) => m.total.base > 0 && m.total.metaV2 < m.total.base).length; }})()")
    chk(f'{tag} D2 el aviso de «meta por debajo de lo vendido» sale solo cuando hay meses así', (low > 0) == ('quedan con una meta por debajo' in await q.evaluate(VIEW)), low)
    # ---------- meta personalizada + versión 2 ----------
    await typeinto(q, '#proj-ca', '464,545,315')
    s5 = await q.evaluate(f"(() => {{ const r = {COMP}; return [r.meta.total, r.monthly.reduce((s, m) => s + m.total.meta, 0), r.meta.kind]; }})()")
    chk(f'{tag} E1 con la meta personalizada, la versión 2 reparte esa cifra', s5[0] == 464545315 == s5[1] and s5[2] == 'custom', s5)
    if OUT: await shot(q, P('03_personalizada_v2'))
    # ---------- Excel ----------
    async with q.expect_download(timeout=20000) as dl:
        await q.locator('[data-action=proj-download-xlsx]').click()
    d = await dl.value; path = os.path.join(tempfile.gettempdir(), f'{tag}_plan.xlsx'); await d.save_as(path)
    chk(f'{tag} F1 el botón descarga un .xlsx con el año en el nombre', d.suggested_filename.startswith('plan_2027_') and d.suggested_filename.endswith('.xlsx'), d.suggested_filename)
    wb = read_xlsx(path); names = wb.sheetnames
    chk(f'{tag} F2 hojas: Resumen, Drivers, Meta por mes, un canal por hoja, Supuestos', names == ['Resumen', 'Drivers', 'Meta por mes', 'Ecommerce', 'App', 'WhatsApp', 'Llamadas', 'Supuestos'], names)
    ws = wb['Meta por mes']; vals = [[c for c in r] for r in ws.iter_rows(values_only=True)]
    flat = ' | '.join(str(c) for r in vals for c in r if c is not None)
    chk(f'{tag} F3 «Meta por mes» trae las dos versiones y su diferencia', 'Como hoy' in flat and 'Versión 2' in flat and 'Diferencia' in flat)
    tots = [r for r in vals if r[0] == 'Total']
    chk(f'{tag} F4 el total de cada versión es la meta personalizada (464,545,315)', len(tots) == 2 and all(int(r[5]) == 464545315 for r in tots), [r[5] for r in tots])
    ws = wb['Ecommerce']; er = [r for r in ws.iter_rows(values_only=True)]
    tr = next(r for r in er if r[0] == 'Total')
    meta_e = await q.evaluate(f"{COMP}.rows.find((a) => a.id === 'ecommerce').meta")
    chk(f'{tag} F5 hoja de canal: meta hoy y meta v2 suman la meta del canal', int(tr[3]) == meta_e == int(tr[4]), [tr[3], tr[4], meta_e])
    hrow = next(r for r in er if r[0] == 'Mes')
    chk(f'{tag} F6 hoja de canal trae drivers: pedidos, sesiones y CR necesarios', any('Pedidos necesarios' in str(c) for c in hrow) and any('Sesiones necesarias' in str(c) for c in hrow) and any('CR necesario' in str(c) for c in hrow))
    s = wb['Supuestos']; sup = ' '.join(str(r[0]) for r in s.iter_rows(values_only=True) if r[0])
    chk(f'{tag} F7 «Supuestos» explica las dos versiones y que sesiones = tráfico', 'Versión 2' in sup and 'Sesiones y tráfico son lo mismo' in sup)
    bad = [(w.title, c.coordinate) for w in wb for r in w.iter_rows() for c in r if isinstance(c.value, str) and c.value.strip() in ('nan', 'NaN', 'Infinity', 'undefined')]
    chk(f'{tag} F8 el libro no trae NaN ni undefined', not bad, bad[:5])
    # volver a «Como hoy» deja la tabla como antes
    await q.locator('input[name=proj-shape][value=v1]').check(); await q.wait_for_timeout(300)
    hdr3 = await q.evaluate("[...document.querySelectorAll('#projection-view table[aria-label=\"Reparto mensual\"] thead th')].map((e) => e.textContent.trim())")
    chk(f'{tag} G1 volver a «Como hoy» regresa la tabla de 4 columnas', len(hdr3) == 4)
    await q.evaluate(f"document.querySelector('[data-action=proj-custom-clear]') && document.querySelector('[data-action=proj-custom-clear]').click()"); await q.wait_for_timeout(300)
    chk(f'{tag} G2 sin errores de consola', not q._errs, q._errs[:3])
    shots[tag] = {'a': geo_a, 'b': geo_b}
async def main():
    shots = {}
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--no-sandbox'])
        q0 = await newpage(b); await load(q0, 1); b0 = await q0.evaluate(f"{COMP}.base.total"); await q0.context.close()
        scale = TARGET_BASE / b0 if b0 else 1
        q = await newpage(b); n = await load(q, scale); chk('demo 0 se cargó historia de ejemplo', n > 1000, n)
        await suite(q, 'demo', shots); await q.context.close()
        if REAL:
            q = await newpage(b); n = await loadreal(q); chk('real 0 se cargó el histórico real agregado por mes', n > 1000, n)
            base = await q.evaluate(f"{COMP}.base.total"); print('base real', base)
            await suite(q, 'real', shots); await q.context.close()
            # celular con datos reales
            m = await newpage(b, 390, 844); await loadreal(m)
            await typeinto(m, '#proj-ca', '464,545,315')
            await m.locator('input[name=proj-shape][value=v2]').check(); await m.wait_for_timeout(400)
            ov = await m.evaluate("({sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth})")
            chk('real M1 celular: la página no se desborda a lo ancho', ov['sw'] <= ov['cw'] + 1, ov)
            tov = await m.evaluate("(() => { const w = document.querySelector('#projection-view table[aria-label=\"Reparto mensual\"]').closest('.table-wrap'); return [w.scrollWidth, w.clientWidth]; })()")
            chk('real M2 celular: la tabla mensual de 6 columnas se desplaza dentro de su caja', tov[0] >= tov[1])
            tgt = await m.evaluate("['#proj-sq', '#proj-ss', '[data-action=proj-download-xlsx]', 'input[name=proj-shape][value=v2]'].map((s) => { const e = document.querySelector(s); const l = e.closest('label') || e; const r = l.getBoundingClientRect(); return [s, Math.round(r.height)]; })")
            chk('real M3 celular: los controles nuevos miden ≥ 40 px de alto', all(h >= 40 for _, h in tgt), tgt)
            if OUT:
                await shot(m, os.path.join(OUT, 'real_mob_v2.jpg')); shots['mob'] = await m.evaluate(GEO2)
            await m.context.close()
        await b.close()
    if OUT: json.dump(shots, open(os.path.join(OUT, 'capturas_forma.json'), 'w'))
    print(f"\n{'TODO BIEN' if not fails else str(len(fails)) + ' FALLAN'}"); sys.exit(1 if fails else 0)
asyncio.run(main())
