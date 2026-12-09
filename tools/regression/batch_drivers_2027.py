"""Sesiones, ticket, CR, pedidos y pacientes: 2026 contra 2027 (vista Proyección) y hoja «Drivers» del Excel.
Uso: python3 batch_drivers_2027.py <raiz> [carpeta_capturas] [real_monthly.json]"""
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
mny = lambda v: '$' + format(round(v), ',')
clean = lambda x: x.replace(' ?', '').strip()
def read_xlsx(path):
    import openpyxl
    wb = openpyxl.load_workbook(path); return wb
GEOD = """(()=>{ const root=document.getElementById('projection-view').getBoundingClientRect();
  const box = (el) => { if(!el) return null; const r = el.getBoundingClientRect(); return [Math.round(r.left-root.left), Math.round(r.top-root.top), Math.round(r.width), Math.round(r.height)]; };
  const card = document.querySelector('#projection-view [aria-labelledby="pj-d"]'); const tb = card.querySelector('table'); const rows = [...tb.querySelectorAll('tbody tr')];
  const ctrl = card.querySelector('.filters'); const note = card.querySelector('.note');
  return { w: Math.round(root.width), h: Math.round(root.height), card: box(card), controls: box(ctrl), table: box(tb), head: box(tb.querySelector('thead')), sessions: box(rows[0]), cr: box(rows[2]), pat: [box(rows[4]), box(rows[5])], gapcol: [box(tb.querySelector('thead th:last-child'))], note: box(note) }; })()"""

LEDGER = """async () => {
  const E = FP.customerEngine, ch = FP.config.channelIds, dr = E.draftLedger([]); let k = 0;
  const start = E.dayNum('2025-01-01'), end = E.dayNum('2026-10-31');
  for (let d = start; d <= end; d += 1) ch.forEach((c, ci) => { for (let j = 0; j < 3; j++) { k++;
    const cust = `${c}-${(d * 7 + j * 13 + ci * 5) % 900}`; dr.add({ order: `O${k}`, customer: cust, day: d, channel: c, revenue: 700 + ((d + j) % 9) * 50 }); } });
  await FP.customerStore.commit(dr, { id: 'bat-test', fileName: 'ledger.csv' });
  return (await FP.customerStore.info()).orders;
}"""
TBL = "[...document.querySelectorAll('#projection-view table[aria-label^=\"Metas de sesiones\"] tbody tr')].map((tr) => [...tr.children].map((c) => c.innerText.replace(/\\s+/g, ' ').trim()))"
async def drivers_ready(q):
    await q.wait_for_function("(() => { const s = FP.app.state.proj.cust; return s && s.status === 'ready'; })()", timeout=30000); await q.wait_for_timeout(400)
async def suite(q, tag):
    P = lambda s: os.path.join(OUT, f'{tag}_{s}.jpg') if OUT else None
    await typeinto(q, '#proj-ca', '464,545,315')
    await drivers_ready(q)
    t = await q.evaluate(VIEW)
    chk(f'{tag} A1 aparece la tarjeta de sesiones, ticket, CR, pedidos y pacientes', 'Sesiones, ticket, CR, pedidos y pacientes: 2026 contra 2027' in t and await q.locator('table[aria-label^="Metas de sesiones"]').count() == 1)
    hdr = [clean(h) for h in await q.evaluate("[...document.querySelectorAll('#projection-view table[aria-label^=\"Metas de sesiones\"] thead th')].map((e) => e.textContent.trim())")]
    chk(f'{tag} A2 siete columnas: métrica, base, proyección, meta, dos deltas y la brecha', len(hdr) == 7 and hdr[1] == 'Base 2026' and hdr[2] == 'Proyección 2027' and hdr[3] == 'Meta 2027' and 'Brecha' in hdr[6], hdr)
    rows = await q.evaluate(TBL)
    names = [clean(r[0].replace(' estimado', '')) for r in rows]
    chk(f'{tag} A3 filas en el orden pedido', names == ['Sesiones (tráfico)', 'Ticket promedio', 'Conversión (CR)', 'Pedidos', 'Pacientes nuevos', 'Pacientes recurrentes', 'Venta'], names)
    eng = await q.evaluate("(() => { const r = FP.projectionView.compute(FP.app.state); return [r.base.total, r.projection.total, r.meta.total]; })()")
    venta = rows[-1]
    chk(f'{tag} A4 la fila de venta coincide con la base, la proyección y la meta del motor', venta[1] == mny(eng[0]) and venta[2] == mny(eng[1]) and venta[3] == mny(eng[2]), [venta[:4], eng])
    gp = (eng[2] / eng[1] - 1) * 100
    chk(f'{tag} A5 la brecha de venta muestra meta − proyección', ('−' if eng[2] < eng[1] else '+') + mny(abs(eng[2] - eng[1])) in venta[6], venta[6])
    chk(f'{tag} A6 la tarjeta explica que sesiones y tráfico son lo mismo', 'Sesiones y tráfico son lo mismo' in t)
    return rows
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--no-sandbox'])
        q0 = await newpage(b); await load(q0, 1); b0 = await q0.evaluate(f"{COMP}.base.total"); await q0.context.close()
        scale = TARGET_BASE / b0 if b0 else 1
        q = await newpage(b); await load(q, scale)
        # ---------- sin libro de clientes ----------
        rows = await suite(q, 'demo')
        t = await q.evaluate(VIEW)
        chk('demo B1 sin libro de clientes, pacientes salen con guion y hay aviso', rows[4][3] == '—' and rows[5][3] == '—' and 'No hay libro de clientes' in t, rows[4])
        chk('demo B2 sin libro, sesiones, CR, ticket y pedidos sí traen números', all(r[3] != '—' for r in rows[:4]), rows[:4])
        # reparto
        base_s = rows[0][1]
        await q.select_option('#proj-dmix', 'traffic'); await q.wait_for_timeout(300)
        r2 = await q.evaluate(TBL)
        cr_row = r2[2]; sess = r2[0]
        chk('demo C1 «todo por tráfico»: el CR de la meta es igual al de la base y el delta es 0 pp', cr_row[1] == cr_row[3] and '0.00 pp' in cr_row[5], cr_row)
        chk('demo C2 «todo por tráfico»: las sesiones crecen el mismo % que la venta', sess[5].split(' ')[0] == r2[-1][5].split(' ')[0], [sess[5], r2[-1][5]])
        await q.select_option('#proj-dmix', 'aov'); await q.wait_for_timeout(300); r3 = await q.evaluate(TBL)
        chk('demo C3 «todo por ticket»: sesiones y CR no cambian', r3[0][1] == r3[0][3] and r3[2][1] == r3[2][3], [r3[0], r3[2]])
        await q.select_option('#proj-dmix', 'even'); await q.wait_for_timeout(300)
        # canal
        await q.select_option('#proj-dch', 'app'); await q.wait_for_timeout(300)
        r4 = await q.evaluate(TBL); ev = await q.evaluate(f"{COMP}.rows.find((x) => x.id === 'app')")
        chk('demo D1 por canal: la venta de la fila es la del canal', r4[-1][3] == mny(ev['meta']) and r4[-1][1] == mny(ev['base']), [r4[-1], ev['meta']])
        await q.select_option('#proj-dch', 'total'); await q.wait_for_timeout(200)
        # % de nuevos: sin libro no cambia nada visible pero no debe romper; valida el rango
        await typeinto(q, '#proj-dnew', '150'); tt = await q.evaluate("document.getElementById('toast') ? document.getElementById('toast').textContent : ''")
        chk('demo E1 un % de nuevos fuera de 0 a 100 avisa', 'nuevos' in tt.lower() and await q.input_value('#proj-dnew') == '', tt)
        if OUT: await shot(q, os.path.join(OUT, 'demo_01_sin_libro.jpg'))
        # ---------- con libro de clientes ----------
        n = await q.evaluate(LEDGER); chk('demo F0 se cargó un libro de clientes de ejemplo', n > 1000, n)
        await q.evaluate("FP.app.state.proj.cust = null; FP.app.render()"); await q.wait_for_timeout(300); await drivers_ready(q)
        rows = await q.evaluate(TBL); t = await q.evaluate(VIEW)
        chk('demo F1 con libro, los pacientes ya traen números', all(re.search(r'\d', rows[i][3]) for i in (4, 5)) and 'No hay libro de clientes' not in t, rows[4:6])
        newm = int(rows[4][3].replace(',', '')); recm = int(rows[5][3].replace(',', '')); newb = int(rows[4][1].replace(',', '')); recb = int(rows[5][1].replace(',', ''))
        ordm = int(rows[3][3].replace(',', '')); ordb = int(rows[3][1].replace(',', ''))
        chk('demo F2 la mezcla de nuevos se mantiene de 2026 a 2027 (±0.3 pp)', abs(newm / (newm + recm) - newb / (newb + recb)) < 0.003, [newb, recb, newm, recm])
        chk('demo F3 pacientes crecen como los pedidos', abs((newm + recm) / (newb + recb) - ordm / ordb) < 0.003, [(newm + recm) / (newb + recb), ordm / ordb])
        await typeinto(q, '#proj-dnew', '40'); rows = await q.evaluate(TBL)
        n2 = int(rows[4][3].replace(',', '')); r2_ = int(rows[5][3].replace(',', ''))
        chk('demo F4 con 40 % de nuevos, los nuevos de 2027 son el 40 % de los pacientes y el total no cambia', abs(n2 / (n2 + r2_) - 0.4) < 0.003 and abs((n2 + r2_) - (newm + recm)) <= 2, [n2, r2_])
        chk('demo F5 el delta de pacientes nuevos contra 2026 es distinto al de recurrentes', rows[4][5] != rows[5][5], [rows[4][5], rows[5][5]])
        if OUT: await shot(q, os.path.join(OUT, 'demo_02_con_libro.jpg'))
        eng_t0 = await q.evaluate("(() => { const r = FP.projectionView.compute(FP.app.state); return [r.base.total, r.projection.total, r.meta.total]; })()")
        # ---------- Excel ----------
        async with q.expect_download(timeout=30000) as dl:
            await q.locator('[data-action=proj-download-xlsx]').click()
        d = await dl.value; path = os.path.join(tempfile.gettempdir(), 'drv_plan.xlsx'); await d.save_as(path)
        import openpyxl
        wb = openpyxl.load_workbook(path); chk('demo G1 el Excel trae la hoja «Drivers» después del Resumen', wb.sheetnames[:3] == ['Resumen', 'Drivers', 'Meta por mes'], wb.sheetnames)
        ws = wb['Drivers']; vals = [list(r) for r in ws.iter_rows(values_only=True)]
        flat = ' | '.join(str(c) for r in vals for c in r if c is not None)
        chk('demo G2 «Drivers» trae total, canales, las 7 métricas y el reparto', all(x in flat for x in ['Total digital', 'Ecommerce', 'Sesiones (tráfico)', 'Ticket promedio', 'Conversión (CR)', 'Pedidos', 'Pacientes nuevos (estimado)', 'Pacientes recurrentes (estimado)', 'Parejo']), flat[:200])
        i0 = next(i for i, r in enumerate(vals) if r[0] == 'Total digital'); vr = next(r for r in vals[i0:] if r[0] == 'Venta')
        chk('demo G3 en el Excel la venta total = base, proyección y meta de la pantalla', round(vr[1]) == round(eng_t0[0]) and round(vr[2]) == round(eng_t0[1]) and round(vr[3]) == round(eng_t0[2]), [vr[1:4], eng_t0])
        pr = next(r for r in vals[i0:] if r[0] == 'Pacientes nuevos (estimado)')
        chk('demo G4 en el Excel los pacientes nuevos traen valor y 40 % de nuevos aplicado', isinstance(pr[3], (int, float)) and pr[3] > 0 and '40' in flat, pr[:4])
        cr = next(r for r in vals[i0:] if r[0] == 'Conversión (CR)')
        chk('demo G5 el CR trae deltas en puntos y sin %', cr[4] is None and isinstance(cr[5], (int, float)), cr)
        bad = [c.coordinate for w in wb for r in w.iter_rows() for c in r if isinstance(c.value, str) and c.value.strip() in ('nan', 'NaN', 'Infinity', 'undefined')]
        chk('demo G6 sin NaN ni undefined', not bad, bad[:5])
        chk('demo H1 sin errores de consola', not q._errs, q._errs[:3])
        await q.context.close()
        # ---------- datos reales ----------
        if REAL:
            q = await newpage(b); await loadreal(q); rows = await suite(q, 'real')
            eng_t = await q.evaluate("(() => { const r = FP.projectionView.compute(FP.app.state); return [r.base.total, r.projection.total, r.meta.total]; })()"); print('real base/proy/meta', eng_t)
            print('real filas', rows)
            if OUT: await shot(q, os.path.join(OUT, 'real_01_sin_libro.jpg')); geo = await q.evaluate(GEOD)
            await q.evaluate(LEDGER); await q.evaluate("FP.app.state.proj.cust = null; FP.app.render()"); await q.wait_for_timeout(300); await drivers_ready(q)
            if OUT: await shot(q, os.path.join(OUT, 'real_02_ejemplo_libro.jpg')); geo2 = await q.evaluate(GEOD)
            chk('real H1 sin errores de consola', not q._errs, q._errs[:3]); await q.context.close()
            m = await newpage(b, 390, 844); await loadreal(m); await typeinto(m, '#proj-ca', '464,545,315'); await drivers_ready(m)
            ov = await m.evaluate("({sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth})")
            chk('real M1 celular: la página no se desborda', ov['sw'] <= ov['cw'] + 1, ov)
            tgt = await m.evaluate("['#proj-dch', '#proj-dmix', '#proj-dnew'].map((s) => [s, Math.round(document.querySelector(s).getBoundingClientRect().height)])")
            chk('real M2 celular: los controles miden ≥ 40 px', all(h >= 40 for _, h in tgt), tgt)
            if OUT: await shot(m, os.path.join(OUT, 'real_mob_drivers.jpg')); gm = await m.evaluate(GEOD); json.dump({'a': geo, 'b': geo2, 'mob': gm}, open(os.path.join(OUT, 'capturas_drivers.json'), 'w'))
            await m.context.close()
        await b.close()
    print(f"\n{'TODO BIEN' if not fails else str(len(fails)) + ' FALLAN'}"); sys.exit(1 if fails else 0)
asyncio.run(main())
