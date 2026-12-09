// Drivers 2026 vs 2027 (sesiones, CR, ticket, pedidos, pacientes).  node tools/test-projection-drivers.js
const fs = require('fs'), vm = require('vm');
const ctx = { console, Math, Number, Object, Array, Date, JSON, Set, String, Error, Map, Uint8Array, TextEncoder }; ctx.globalThis = ctx; ctx.window = undefined; vm.createContext(ctx);
const IDS = ['ecommerce', 'app', 'whatsapp', 'llamadas'];
ctx.FP = { config: { channelIds: IDS, channels: IDS.map((id) => ({ id, label: id })) }, calendar: { toISODate: (d) => d.toISOString().slice(0, 10) } };
ctx.FP.dataStore = { cached: (s, k, d, fn) => fn(), resolveLatest: (s, t) => (t === 'historical' ? s.rows : []) };
['js/calculations/weights.js', 'js/forecast/distribution.js', 'js/projection/projectionCalibration.js', 'js/projection/projection.js', 'js/projection/projectionDrivers.js'].forEach((f) => vm.runInContext(fs.readFileSync(f, 'utf8'), ctx));
const PJ = ctx.FP.projection, PD = ctx.FP.projectionDrivers; let bad = 0, n = 0;
const t = (name, c, d) => { n++; console.log((c ? '✔ ' : '✘ ') + name + (!c && d !== undefined ? ' — ' + JSON.stringify(d) : '')); if (!c) bad++; };
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e * Math.max(1, Math.abs(a), Math.abs(b));
const DAILY = { ecommerce: 550000, app: 250000, whatsapp: 120000, llamadas: 80000 };
function rows(noTrafficFor) {
  const out = [];
  for (let y = 2025; y <= 2026; y++) for (let m = 1; m <= (y === 2025 ? 12 : 9); m++) {
    const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
    for (let d = 1; d <= dim; d++) IDS.forEach((ch) => {
      const rev = DAILY[ch] * (y === 2026 ? (ch === 'app' ? 1.3 : 1.0) : 1);
      const mt = { revenue: { source: 'observed', value: rev }, orders: { source: 'observed', value: rev / 800 } };
      if (ch !== noTrafficFor) mt.trafficVolume = { source: 'observed', value: rev / 800 * 40 };
      out.push({ date: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, channel: ch, metrics: mt });
    });
  }
  return out;
}
const res = (noT) => PJ.build({ rows: rows(noT) }, { baseYear: 2026, growth: 0.16, today: '2026-10-05', custom: { amount: 464545315 }, use: 'custom' });
const R = res(null);
const cust = Object.fromEntries(IDS.map((id, i) => [id, { orders: 1000 * (i + 1), patientMonths: 800 * (i + 1), newPatients: 200 * (i + 1), reliable: true }]));
const met = (D, id, k) => (id === 'total' ? D.total : D.rows.find((r) => r.id === id)).metrics.find((m) => m.key === k);

/* ---------- identidades ---------- */
['even', 'traffic', 'traffic_cr', 'aov'].forEach((mx) => {
  const D = PD.build(R, { mix: mx, cust });
  t(`[${mx}] sesiones × CR × ticket = venta, en meta y proyección, por canal`, D.rows.every((r) => ['meta', 'proj'].every((sc) => { const g = (k) => met(D, r.id, k)[sc]; return near(g('sessions') * g('cr') * g('aov'), g('revenue')); })));
  t(`[${mx}] pedidos = sesiones × CR y pedidos × ticket = venta`, D.rows.every((r) => { const g = (k) => met(D, r.id, k).meta; return near(g('sessions') * g('cr'), g('orders')) && near(g('orders') * g('aov'), g('revenue')); }));
  t(`[${mx}] la venta de la meta suma la meta total`, near(met(D, 'total', 'revenue').meta, R.meta.total) && near(met(D, 'total', 'revenue').proj, R.projection.total) && near(met(D, 'total', 'revenue').base, R.base.total));
});
const E = PD.build(R, { mix: 'even', cust });
t('el reparto parejo sube tráfico, CR y ticket el mismo factor', (() => { const s = met(E, 'ecommerce', 'sessions'), c = met(E, 'ecommerce', 'cr'), a = met(E, 'ecommerce', 'aov'); return near(s.meta / s.base, c.meta / c.base) && near(s.meta / s.base, a.meta / a.base); })());
const T = PD.build(R, { mix: 'traffic', cust });
t('todo por tráfico: CR y ticket no cambian; sesiones crecen como la venta', met(T, 'ecommerce', 'cr').meta === met(T, 'ecommerce', 'cr').base && near(met(T, 'ecommerce', 'aov').meta, met(T, 'ecommerce', 'aov').base) && near(met(T, 'ecommerce', 'sessions').dMeta.rel, met(T, 'ecommerce', 'revenue').dMeta.rel));
const A = PD.build(R, { mix: 'aov', cust });
t('todo por ticket: sesiones y CR no cambian', near(met(A, 'ecommerce', 'sessions').meta, met(A, 'ecommerce', 'sessions').base) && near(met(A, 'ecommerce', 'cr').meta, met(A, 'ecommerce', 'cr').base));
t('un reparto inválido cae a «parejo»', PD.build(R, { mix: 'x' }).mix === 'even');

/* ---------- deltas y brechas ---------- */
const rv = met(E, 'total', 'revenue');
t('delta de la meta contra la base = meta ÷ base − 1', near(rv.dMeta.rel, R.meta.total / R.base.total - 1) && near(rv.dProj.rel, R.projection.total / R.base.total - 1));
t('brecha = meta − proyección (abs y %)', near(rv.gap.abs, R.meta.total - R.projection.total) && near(rv.gap.rel, R.meta.total / R.projection.total - 1));
const cr = met(E, 'ecommerce', 'cr');
t('CR: delta y brecha en puntos porcentuales, sin %', near(cr.dMeta.abs, (cr.meta - cr.base) * 100) && cr.dMeta.rel === null && near(cr.gap.abs, (cr.meta - cr.proj) * 100));
t('cada fila trae base, proyección, meta, delta y brecha', E.rows.concat([E.total]).every((r) => r.metrics.length === 7 && r.metrics.every((m) => 'dProj' in m && 'dMeta' in m && 'gap' in m)));
t('el total digital tiene CR = pedidos ÷ sesiones y ticket = venta ÷ pedidos', (() => { const o = met(E, 'total', 'orders'), s = met(E, 'total', 'sessions'), a = met(E, 'total', 'aov'), c = met(E, 'total', 'cr'); return near(c.meta, o.meta / s.meta) && near(a.meta, rv.meta / o.meta); })());

/* ---------- pacientes ---------- */
const o1 = met(E, 'ecommerce', 'orders'), n1 = met(E, 'ecommerce', 'newPatients'), r1 = met(E, 'ecommerce', 'recPatients');
const opp = cust.ecommerce.orders / cust.ecommerce.patientMonths, ns = cust.ecommerce.newPatients / cust.ecommerce.patientMonths;
t('pacientes base = pedidos base ÷ pedidos por paciente; nuevos = su % de nuevos', near(n1.base + r1.base, o1.base / opp) && near(n1.base, o1.base / opp * ns));
t('en 2027 el % de nuevos se mantiene y pacientes = pedidos ÷ pedidos por paciente', near(n1.meta / (n1.meta + r1.meta), ns) && near(n1.meta + r1.meta, o1.meta / opp));
const N2 = PD.build(R, { mix: 'even', cust, newShare: 0.4 }), n2 = met(N2, 'ecommerce', 'newPatients'), r2 = met(N2, 'ecommerce', 'recPatients');
t('un % de nuevos propio mueve la mezcla pero no el total de pacientes de 2027', near(n2.meta / (n2.meta + r2.meta), 0.4) && near(n2.meta + r2.meta, n1.meta + r1.meta) && near(n2.base, n1.base));
t('el total digital de pacientes suma los canales', near(met(E, 'total', 'newPatients').meta, E.rows.reduce((s, r) => s + met(E, r.id, 'newPatients').meta, 0)));
const S0 = PD.build(R, { mix: 'even' });
t('sin libro de clientes las filas de pacientes salen vacías y hay aviso', met(S0, 'total', 'newPatients').meta === null && !met(S0, 'total', 'newPatients').available && S0.notes.some((x) => /libro de clientes/.test(x)) && S0.hasPatients === false);
t('sin libro, el resto de las filas sigue completo', met(S0, 'total', 'sessions').available && met(S0, 'total', 'orders').available);
t('un canal sin pacientes lo avisa y no rompe el total', (() => { const c2 = { ...cust }; delete c2.llamadas; const D = PD.build(R, { cust: c2 }); return D.notes.some((x) => /llamadas/.test(x)) && met(D, 'llamadas', 'newPatients').meta === null && fin(met(D, 'total', 'newPatients').meta); })());
function fin(x) { return typeof x === 'number' && Number.isFinite(x); }
t('«nuevo» poco confiable se avisa', PD.build(R, { cust: { ...cust, app: { ...cust.app, reliable: false } } }).notes.some((x) => /poco confiable/.test(x)));
t('custSummary suma los meses y detecta confiabilidad', (() => { const a = { status: 'ok', monthly: [{ orders: { total: 10 }, customers: { total: 8, new: 3 }, reliableNew: true }, { orders: { total: 20 }, customers: { total: 12, new: 4 }, reliableNew: false }] }; const s = PD.custSummary(a); return s.orders === 30 && s.patientMonths === 20 && s.newPatients === 7 && s.reliable === false; })());
t('custSummary sin libro o sin meses es null', PD.custSummary({ status: 'no_ledger' }) === null && PD.custSummary({ status: 'ok', monthly: [] }) === null && PD.custSummary(null) === null);

/* ---------- canal sin tráfico ---------- */
const RN = res('whatsapp'), DN = PD.build(RN, { mix: 'even', cust });
t('canal sin tráfico: queda la venta y lo demás vacío, con aviso', met(DN, 'whatsapp', 'revenue').available === false || met(DN, 'whatsapp', 'revenue').meta > 0, null);
t('canal sin tráfico: sin sesiones, CR, ticket, pedidos ni pacientes', ['sessions', 'cr', 'aov', 'orders', 'newPatients', 'recPatients'].every((k) => met(DN, 'whatsapp', k).meta === null) && DN.notes.some((x) => /whatsapp/.test(x)));
t('con un canal sin pedidos el total no inventa sesiones, pedidos, CR ni ticket', ['sessions', 'cr', 'aov', 'orders', 'newPatients'].every((k) => met(DN, 'total', k).meta === null) && met(DN, 'total', 'revenue').meta > 0);
t('los otros canales siguen completos', met(DN, 'ecommerce', 'orders').available && met(DN, 'ecommerce', 'sessions').available);
t('sin datos devuelve hasData=false', PD.build({ hasData: false }).hasData === false && PD.build(null).hasData === false);
t('ningún valor es NaN o Infinity', [E, T, A, N2, S0, DN].every((D) => D.rows.concat([D.total]).every((r) => r.metrics.every((m) => ['base', 'proj', 'meta'].every((k) => m[k] === null || fin(m[k]))))));
console.log(`\n${n - bad}/${n} OK`); process.exit(bad ? 1 : 0);
