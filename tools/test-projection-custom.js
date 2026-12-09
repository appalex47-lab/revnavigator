// Meta personalizada de la proyección del año siguiente.  node tools/test-projection-custom.js
// Regla: sin cifra personalizada (o con la propuesta elegida) todo sale igual que antes; con ella, solo cambia la meta en uso.
const fs = require('fs'), vm = require('vm');
const ctx = { console, Math, Number, Object, Array, Date, JSON, Set, String, Error, Map }; ctx.globalThis = ctx; ctx.window = undefined; vm.createContext(ctx);
const IDS = ['ecommerce', 'app', 'whatsapp', 'llamadas'];
ctx.FP = { config: { channelIds: IDS, channels: IDS.map((id) => ({ id, label: id })) }, calendar: { toISODate: (d) => d.toISOString().slice(0, 10) } };
ctx.FP.dataStore = { cached: (store, key, deps, fn) => fn(), resolveLatest: (store, type) => (type === 'historical' ? store.rows : []) };
['js/calculations/weights.js', 'js/forecast/distribution.js', 'js/projection/projectionCalibration.js', 'js/projection/projection.js'].forEach((f) => vm.runInContext(fs.readFileSync(f, 'utf8'), ctx));
const PJ = ctx.FP.projection; let bad = 0, n = 0;
const t = (name, c, d) => { n++; console.log((c ? '✔ ' : '✘ ') + name + (!c && d !== undefined ? ' — ' + JSON.stringify(d) : '')); if (!c) bad++; };
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;

/* ---------- Datos: 2025 completo y 2026 hasta septiembre (+6 % en 2026), 4 canales con distinto peso ---------- */
const DAILY = { ecommerce: 550000, app: 250000, whatsapp: 120000, llamadas: 80000 };
function rows() {
  const out = [];
  for (let y = 2025; y <= 2026; y++) for (let m = 1; m <= (y === 2025 ? 12 : 9); m++) {
    const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
    for (let d = 1; d <= dim; d++) IDS.forEach((ch) => {
      const rev = DAILY[ch] * (y === 2026 ? 1.06 : 1);
      out.push({ date: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, channel: ch,
        metrics: { revenue: { source: 'observed', value: rev }, orders: { source: 'observed', value: rev / 800 }, trafficVolume: { source: 'observed', value: rev / 800 * 40 } } });
    });
  }
  return out;
}
const store = { rows: rows() }, TODAY = '2026-10-05';
const build = (extra) => PJ.build(store, { baseYear: 2026, growth: 0.16, today: TODAY, ...extra });

/* ---------- 1) Sin meta personalizada: igual que antes ---------- */
const A = build({});
t('hay datos y base', A.hasData && A.base.total > 0, A.base && A.base.total);
t('la meta en uso es la propuesta', A.meta.kind === 'proposed' && A.metas.used === 'proposed' && A.metas.custom === null);
t('meta propuesta = base × 1.16 redondeada', A.meta.total === Math.round(A.base.total * 1.16), [A.meta.total, A.base.total]);
const strip = (r) => JSON.stringify({ meta: r.meta.total, g: r.meta.growth, rows: r.rows, monthly: r.monthly, sens: r.sensitivity, gap: r.gap, proj: r.projection, warnings: r.warnings, notes: r.notes });
t('con use=custom pero sin cifra, cae a la propuesta (idéntico)', strip(build({ use: 'custom' })) === strip(A));
t('con cifra pero use=proposed, todo igual que sin cifra', strip(build({ custom: { amount: 464545315 }, use: 'proposed' })) === strip(A));
t('con cifra y use=proposed, la personalizada queda disponible para comparar', build({ custom: { amount: 464545315 } }).metas.custom.total === 464545315);

/* ---------- 2) Con la meta personalizada en uso ---------- */
const AMOUNT = 464545315;
const C = build({ custom: { amount: AMOUNT }, use: 'custom' });
t('la meta en uso es la cifra exacta', C.meta.total === AMOUNT && C.meta.kind === 'custom' && C.metas.used === 'custom', C.meta);
t('el % es un resultado exacto sobre la base', near(C.meta.growth, AMOUNT / C.base.total - 1, 1e-12), [C.meta.growth, AMOUNT / C.base.total - 1]);
t('el reparto por canal suma exactamente la cifra', C.rows.reduce((s, r) => s + r.meta, 0) === AMOUNT, C.rows.map((r) => r.meta));
t('el reparto mensual suma exactamente la cifra', C.monthly.reduce((s, m) => s + m.total.meta, 0) === AMOUNT);
t('la proyección NO cambia (sale de los datos)', C.projection.total === A.projection.total && JSON.stringify(C.rows.map((r) => r.proj)) === JSON.stringify(A.rows.map((r) => r.proj)));
t('la base NO cambia', C.base.total === A.base.total);
t('la brecha es cifra − proyección', C.gap.total === AMOUNT - A.projection.total && near(C.gap.uplift, AMOUNT / A.projection.total - 1, 1e-12), C.gap);
t('las dos metas quedan lado a lado con su brecha', C.metas.proposed.total === A.meta.total && C.metas.proposed.gap === A.meta.total - A.projection.total && C.metas.custom.gap === AMOUNT - A.projection.total);
t('la participación por canal sigue la de la base (igual que la propuesta)', JSON.stringify(C.rows.map((r) => Math.round(r.metaShare * 1e6))) === JSON.stringify(A.rows.map((r) => Math.round(r.metaShare * 1e6))));
t('la sensibilidad marca la fila exacta como «la que usas» y la propuesta deja de serlo', C.sensitivity.filter((s) => s.current).length === 1 && C.sensitivity.find((s) => s.current).custom === true && C.sensitivity.find((s) => s.current).meta === AMOUNT, C.sensitivity);
t('la sensibilidad sigue ordenada por crecimiento', C.sensitivity.every((s, i, a) => i === 0 || a[i - 1].growth <= s.growth));
t('la sensibilidad de la propuesta (sin personalizada) marca 16 %', A.sensitivity.filter((s) => s.current).length === 1 && near(A.sensitivity.find((s) => s.current).growth, 0.16));

/* ---------- 3) Cifra escrita como % exacto ---------- */
const G = build({ custom: { growth: 0.08 }, use: 'custom' });
t('un % exacto da la cifra = base × (1 + %), redondeada', G.meta.total === Math.round(A.base.total * 1.08) && G.meta.kind === 'custom', G.meta.total);
t('si cambia la base, la cifra fija no se mueve y el % sí', (() => {
  const s2 = { rows: store.rows.map((r) => (r.channel === 'ecommerce' && r.date.startsWith('2026-03') ? { ...r, metrics: { ...r.metrics, revenue: { source: 'observed', value: r.metrics.revenue.value * 1.5 } } } : r)) };
  const a = PJ.build(s2, { baseYear: 2026, growth: 0.16, today: TODAY, custom: { amount: AMOUNT }, use: 'custom' });
  return a.base.total !== C.base.total && a.meta.total === AMOUNT && !near(a.meta.growth, C.meta.growth, 1e-9);
})());
t('la cifra escrita como texto («464.545.315») se lee igual', build({ custom: { amount: '464.545.315' }, use: 'custom' }).meta.total === AMOUNT);
t('una cifra ilegible no cambia nada', strip(build({ custom: { amount: 'abc' }, use: 'custom' })) === strip(A));
t('una cifra de 0 o negativa no cambia nada', strip(build({ custom: { amount: 0 }, use: 'custom' })) === strip(A) && strip(build({ custom: { amount: -5 }, use: 'custom' })) === strip(A));

/* ---------- 4) Participaciones editadas ---------- */
const sh = { ecommerce: 55, app: 25, whatsapp: 12, llamadas: 8 };
const S = build({ custom: { amount: AMOUNT }, use: 'custom', shares: sh });
t('con participaciones propias, la meta personalizada se reparte con ellas y suma exacto', S.sharesCustom && S.rows.reduce((s, r) => s + r.meta, 0) === AMOUNT && Math.abs(S.rows[0].meta - AMOUNT * 0.55) <= 1 && Math.abs(S.rows[3].meta - AMOUNT * 0.08) <= 1, S.rows.map((r) => r.meta));
t('la propuesta usa las mismas participaciones', build({ shares: sh }).rows[0].meta === Math.round(Math.round(A.base.total * 1.16) * 0.55) || Math.abs(build({ shares: sh }).rows[0].meta - A.meta.total * 0.55) <= 1);

/* ---------- 5) Exportación ---------- */
const E = PJ.toExport(C, { app: 'RevNavigator', version: 't' });
t('el JSON dice cuál meta se usó y trae las dos', E.assumptions.metaUsed === 'custom' && E.assumptions.metaCustom === AMOUNT && E.assumptions.metaProposed === A.meta.total && E.meta === AMOUNT, E.assumptions);
t('el JSON sin personalizada dice «proposed» y metaCustom null', (() => { const e = PJ.toExport(A, {}); return e.assumptions.metaUsed === 'proposed' && e.assumptions.metaCustom === null; })());
t('el CSV mensual usa la meta en uso', (() => { const csv = PJ.toCsv(C).split('\n').filter((l) => l.startsWith('meta,')).reduce((s, l) => s + Number(l.split(',')[3]), 0); return csv === AMOUNT; })());

/* ---------- 6) Lector de cifras ---------- */
const P = PJ.parseAmount;
[['464,545,315', 464545315], ['464.545.315', 464545315], ['$464 545 315', 464545315], ['464545315', 464545315], ['464.5M', 464500000], ['464,5 millones', 464500000], ['464 millones', 464000000], [464545315.4, 464545315], [' $ 1,000 ', 1000]]
  .forEach(([i, o]) => t(`parseAmount(${JSON.stringify(i)}) = ${o}`, P(i) === o, P(i)));
['', 'abc', null, undefined, 0, -3, '12abc'].forEach((i) => t(`parseAmount(${JSON.stringify(i)}) = null`, P(i) === null, P(i)));

console.log(`\n${n - bad}/${n} OK`); process.exit(bad ? 1 : 0);
