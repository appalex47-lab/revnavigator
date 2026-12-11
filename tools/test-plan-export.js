// Versión 2 de la distribución mensual y Excel del plan.  node tools/test-plan-export.js [salida.xlsx]
// Reglas: «Como hoy» no cambia; la versión 2 suma lo mismo por canal; el 4.º trimestre no pasa del tope; el Excel trae ambas versiones.
const fs = require('fs'), vm = require('vm');
const ctx = { console, Math, Number, Object, Array, Date, JSON, Set, String, Error, Map, Uint8Array, TextEncoder, Blob: undefined }; ctx.globalThis = ctx; ctx.window = undefined; vm.createContext(ctx);
const IDS = ['ecommerce', 'app', 'whatsapp', 'llamadas'];
ctx.FP = { config: { channelIds: IDS, channels: IDS.map((id) => ({ id, label: { ecommerce: 'Ecommerce', app: 'App', whatsapp: 'WhatsApp', llamadas: 'Llamadas' }[id] })) }, calendar: { toISODate: (d) => d.toISOString().slice(0, 10) } };
ctx.FP.dataStore = { cached: (store, key, deps, fn) => fn(), resolveLatest: (store, type) => (type === 'historical' ? store.rows : []) };
['js/calculations/weights.js', 'js/forecast/distribution.js', 'js/projection/projectionCalibration.js', 'js/projection/projection.js', 'js/projection/projectionDrivers.js', 'js/export/zip.js', 'js/export/xlsxWriter.js', 'js/export/planExport.js'].forEach((f) => { if (fs.existsSync(f)) vm.runInContext(fs.readFileSync(f, 'utf8'), ctx); });
const PJ = ctx.FP.projection, PE = ctx.FP.planExport; let bad = 0, n = 0;
const t = (name, c, d) => { n++; console.log((c ? '✔ ' : '✘ ') + name + (!c && d !== undefined ? ' — ' + JSON.stringify(d) : '')); if (!c) bad++; };
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;

/* 2025 completo y 2026 hasta septiembre; octubre-diciembre pesan el doble (temporada) */
const DAILY = { ecommerce: 550000, app: 250000, whatsapp: 120000, llamadas: 80000 };
const SEAS = [0.9, 0.85, 0.9, 0.95, 1, 0.95, 0.9, 0.95, 1, 1.4, 1.6, 2.0];
function rows() {
  const out = [];
  for (let y = 2025; y <= 2026; y++) for (let m = 1; m <= (y === 2025 ? 12 : 9); m++) {
    const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
    for (let d = 1; d <= dim; d++) IDS.forEach((ch) => {
      const rev = DAILY[ch] * SEAS[m - 1] * (y === 2026 ? 1.06 : 1);
      out.push({ date: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, channel: ch,
        metrics: { revenue: { source: 'observed', value: rev }, orders: { source: 'observed', value: rev / 800 }, trafficVolume: { source: 'observed', value: rev / 800 * 40 } } });
    });
  }
  return out;
}
const store = { rows: rows() }, TODAY = '2026-10-05';
const build = (extra) => PJ.build(store, { baseYear: 2026, growth: 0.16, today: TODAY, ...extra });
const sumK = (res, id, k) => res.monthly.reduce((s, m) => s + m.byChannel[id][k], 0);

/* ---------- 1) Sin elegir versión 2: todo igual que hoy ---------- */
const A = build({});
t('por defecto la forma es la de hoy', A.shape.mode === 'v1' && A.shape.q4Cap === null && A.shape.smooth === 0);
t('«meta» = «metaV1» en cada mes y canal', A.monthly.every((m) => IDS.every((id) => m.byChannel[id].meta === m.byChannel[id].metaV1)));
t('el 4.º trimestre de la base pesa más del 35 % (hay temporada)', A.shape.q4.base > 0.35, A.shape.q4);
t('con shape v2 sin tope ni suavizado, v2 = v1', JSON.stringify(build({ shape: { mode: 'v2', q4Cap: null, smooth: 0 } }).monthly.map((m) => m.total.metaV2)) === JSON.stringify(A.monthly.map((m) => m.total.metaV1)));
const strip = (r) => JSON.stringify({ meta: r.meta.total, rows: r.rows, proj: r.projection, sens: r.sensitivity, gap: r.gap, mp: r.monthly.map((m) => [m.total.base, m.total.proj, m.total.metaV1]) });
t('elegir la versión 2 no mueve meta total, proyección, filas ni sensibilidad', strip(build({ shape: { mode: 'v2', q4Cap: 0.3, smooth: 0.5 } })) === strip(A));

/* ---------- 2) Versión 2 ---------- */
const B = build({ shape: { mode: 'v2', q4Cap: 0.30, smooth: 0.4 } });
t('con v2 en uso, «meta» = «metaV2»', B.monthly.every((m) => IDS.every((id) => m.byChannel[id].meta === m.byChannel[id].metaV2)));
t('cada canal suma lo mismo en v1 y en v2 (la meta anual no cambia)', IDS.every((id) => sumK(B, id, 'metaV1') === sumK(B, id, 'metaV2') && sumK(B, id, 'metaV1') === B.rows.find((r) => r.id === id).meta));
t('el total anual es la meta en uso', B.monthly.reduce((s, m) => s + m.total.metaV2, 0) === B.meta.total);
t('el 4.º trimestre de v2 no pasa del tope', B.shape.q4.v2 <= 0.30 + 1e-6, B.shape.q4);
t('v2 baja el 4.º trimestre contra hoy', B.shape.q4.v2 < B.shape.q4.v1);
t('cada canal respeta el tope', IDS.every((id) => B.shape.q4Channels[id].v2 <= 0.30 + 1e-6), B.shape.q4Channels);
t('v2 sube los meses de enero a septiembre', B.monthly.slice(0, 9).every((m) => m.total.metaV2 >= m.total.metaV1));
t('la proyección no cambia con la forma', B.monthly.every((m, i) => m.total.proj === A.monthly[i].total.proj));
const C1 = build({ shape: { mode: 'v2', q4Cap: 0.5, smooth: 0 } });
t('un tope que la base no alcanza no cambia nada', JSON.stringify(C1.monthly.map((m) => m.total.metaV2)) === JSON.stringify(A.monthly.map((m) => m.total.metaV1)), [A.shape.q4]);
const C2 = build({ shape: { mode: 'v2', q4Cap: null, smooth: 1 } });
const dim = (m) => new Date(Date.UTC(2027, m, 0)).getUTCDate();
t('suavizado 100 % = reparto por días del mes', C2.monthly.every((m) => Math.abs(m.total.metaV2 / C2.meta.total - dim(m.month) / 365) < 0.0005), C2.monthly.map((m) => m.total.metaV2 / C2.meta.total));
const sm = [0, 0.25, 0.5, 0.75, 1].map((s) => build({ shape: { mode: 'v2', smooth: s } }).shape.q4.v2);
t('más suavizado, menos peso del 4.º trimestre (monótono)', sm.every((x, i) => i === 0 || x <= sm[i - 1] + 1e-9), sm);
t('parámetros fuera de rango se acotan (suavizado 7 → 1, 4.º trimestre 0 → sin tope)', (() => { const r = build({ shape: { mode: 'v2', q4Cap: 0, smooth: 7 } }); return r.shape.smooth === 1 && r.monthly.every((m) => m.total.metaV2 > 0); })());
t('shapeV2 con pesos en cero → forma pareja que suma 1', (() => { const w = PJ.shapeV2(new Array(12).fill(0), { year: 2027 }); return near(w.reduce((a, b) => a + b, 0), 1); })());
t('shapeV2 suma 1 siempre', [[null, 0], [0.3, 0.2], [0.2, 1], [0.9, 0.5]].every(([c, s]) => near(PJ.shapeV2(SEAS, { q4Cap: c, smooth: s, year: 2027 }).reduce((a, b) => a + b, 0), 1)));
t('con la meta personalizada, v2 reparte esa cifra', (() => { const r = build({ custom: { amount: 464545315 }, use: 'custom', shape: { mode: 'v2', q4Cap: 0.3, smooth: 0.4 } }); return r.meta.total === 464545315 && r.monthly.reduce((s, m) => s + m.total.meta, 0) === 464545315; })());
t('los meses traen pedidos y sesiones del año base', A.monthly[0].byChannel.ecommerce.orders > 0 && A.monthly[0].byChannel.ecommerce.traffic > 0);

/* ---------- 3) Excel ---------- */
const book = PE.buildPlanBook(B, { name: 'Prueba', generatedAt: '2026-10-05' });
const names = book.sheets.map((s) => s.name);
t('hojas: Cómo leer, Resumen, Meta por mes, 4 canales', JSON.stringify(names) === JSON.stringify(['Cómo leer', 'Resumen', 'Meta por mes', 'Ecommerce', 'App', 'WhatsApp', 'Llamadas']), names);
const SH = (nm, b = book) => b.sheets.find((x) => x.name === nm);
const cells = (sh) => sh.rows.flat().filter((c) => c !== null && c !== undefined);
const txt = (sh) => cells(sh).map((c) => (typeof c === 'object' ? c.v : c)).join('|');
t('«Meta por mes» trae las dos versiones y la diferencia', /V1 \(como 2026\)/.test(txt(SH('Meta por mes'))) && /V2 \(suavizada\)/.test(txt(SH('Meta por mes'))) && /Diferencia entre versiones/.test(txt(SH('Meta por mes'))));
const mm = SH('Meta por mes').rows;
const rowsOf = (label) => { const i = mm.findIndex((r) => r[0] && r[0].v === label); return i; };
t('el total de cada versión en «Meta por mes» es la meta', (() => { const tot = mm.filter((r) => r[0] && r[0].v === 'Total'); return tot.length === 2 && tot.every((r) => r[5].v === B.meta.total); })());
const eco = SH('Ecommerce'), ecoTot = eco.rows.find((r) => r[0] && r[0].v === 'Total');
const ecoRow = B.rows.find((r) => r.id === 'ecommerce');
t('hoja de canal: total de meta hoy y v2 = meta del canal', ecoTot[3].v === ecoRow.meta && ecoTot[4].v === ecoRow.meta);
t('hoja de canal: 12 meses + total', eco.rows.filter((r) => r[0] && /^(Ene|Feb|Mar|Abr|May|Jun|Jul|Ago|Sep|Oct|Nov|Dic)/.test(typeof r[0] === 'string' ? r[0] : '')).length === 12);
const d = PE.drivers(B.channels[0], 1e6, 1000);
t('drivers: pedidos = meta ÷ ticket; sesiones = pedidos ÷ CR', near(d.orders, 1e6 / B.channels[0].aov) && near(d.sessions, d.orders / B.channels[0].cr) && near(d.crReq, d.orders / 1000));
t('drivers por mes: usan el ticket y el CR de ese mes', (() => { const x = PE.drivers({ aov: 1, cr: 1 }, 900, { revenue: 1000, orders: 10, traffic: 200 }); return near(x.orders, 9) && near(x.sessions, 180) && near(x.crReq, 9 / 200); })());
t('drivers por mes: si al mes le falta dato, usan los del año', (() => { const x = PE.drivers({ aov: 50, cr: 0.1 }, 1000, { revenue: 0, orders: 0, traffic: 300 }); return near(x.orders, 20) && near(x.sessions, 200); })());
t('hoja de canal: un mes con meta menor que su venta no pide más pedidos que los que tuvo', eco.rows.filter((r) => typeof r[0] === 'string' && r[3] && r[1] && r[10] && r[13] && r[3].v < r[1].v).every((r) => r[13].v <= r[10].v));
t('hoja de canal: pedidos necesarios del total = suma de los 12 meses', (() => { const ms = eco.rows.filter((r) => typeof r[0] === 'string' && r[13] && typeof r[13].v === 'number'); return ms.length === 12 && ms.reduce((s, r) => s + r[13].v, 0) === ecoTot[13].v; })());
t('drivers sin ticket o sin tráfico quedan vacíos, no NaN', (() => { const x = PE.drivers({ aov: null, cr: null }, 1e6, 0); return x.orders === null && x.sessions === null && x.crReq === null; })());
t('ninguna celda es NaN ni Infinity', book.sheets.every((s) => s.rows.flat().every((c) => !(c && typeof c === 'object' && typeof c.v === 'number' && !Number.isFinite(c.v)))));
t('el nombre del archivo lleva el año objetivo', /^plan_2027_/.test(PE.fileName(B)));
t('sin datos no exporta', (() => { try { PE.buildPlanBook({ hasData: false }); return false; } catch (e) { return true; } })());
/* ---------- hoja Drivers ---------- */
const cust = Object.fromEntries(IDS.map((id, i) => [id, { orders: 1000 * (i + 1), patientMonths: 800 * (i + 1), newPatients: 200 * (i + 1), reliable: true }]));
const drv = ctx.FP.projectionDrivers.build(B, { mix: 'even', cust });
const bookD = PE.buildPlanBook(B, { name: 'Prueba', generatedAt: '2026-10-05', drivers: drv });
t('con motores, la hoja «Motores» va después del Resumen', bookD.sheets.map((x) => x.name).slice(0, 4).join('|') === 'Cómo leer|Resumen|Motores|Meta por mes', bookD.sheets.map((x) => x.name));
t('sin motores el libro no trae esa hoja', !names.includes('Motores'));
const dtxt = txt(SH('Motores', bookD));
t('«Drivers» trae total y los 4 canales, y las 7 métricas', ['Total digital', 'Ecommerce', 'App', 'WhatsApp', 'Llamadas'].every((x) => dtxt.includes(x)) && ['Tráfico', 'Ticket promedio ($)', 'Conversión (%)', 'Pedidos', 'Pacientes nuevos (estimado)', 'Pacientes que repiten (estimado)', 'Venta ($)'].every((x) => dtxt.includes(x)));
t('«Motores» dice el reparto del crecimiento y la fórmula de la venta', /parejo/.test(dtxt) && /Venta = tráfico × conversión × ticket promedio/.test(dtxt));
const dv = SH('Motores', bookD).rows, tr0 = dv.findIndex((r) => r[0] && r[0].v === 'Total digital'), rev = dv.slice(tr0).find((r) => r[0] === 'Venta ($)');
t('«Drivers»: la venta del total es la base, la proyección y la meta', rev[1].v === B.base.total && rev[2].v === B.projection.total && rev[3].v === B.meta.total, rev.slice(1, 4).map((c) => c.v));
const crr = dv.slice(tr0).find((r) => r[0] === 'Conversión (%)');
t('«Drivers»: CR con delta en puntos (sin %)', crr[4].v === null && typeof crr[5].v === 'number');
t('«Drivers»: el CR va con 2 decimales (0.00 %) para ver 1.53 → 1.66', crr[1].f === 'pct2' && crr[2].f === 'pct2' && crr[3].f === 'pct2');
t('«Drivers» sin libro de clientes deja pacientes vacíos', (() => { const b = PE.buildPlanBook(B, { drivers: ctx.FP.projectionDrivers.build(B, {}) }), r = b.sheets.find((x) => x.name === 'Motores').rows.find((x) => x[0] === 'Pacientes nuevos (estimado)'); return r && r[1].v === null; })());
/* ---------- lenguaje claro ---------- */
const all = book.sheets.map(txt).join('|') + '|' + bookD.sheets.map(txt).join('|');
t('lenguaje claro: sin jerga ni anglicismos sueltos (share, gap, performa, AOV, drivers)', !/\b(share|gap|performa|AOV|drivers?)\b/i.test(all), (all.match(/\b(share|gap|performa|AOV|drivers?)\b/gi) || []).slice(0, 5));
t('lenguaje claro: «Cómo leer» trae glosario de brecha, tráfico, conversión, ticket y puntos porcentuales', ['Brecha', 'Tráfico', 'Conversión', 'Ticket promedio', 'Puntos porcentuales'].every((w) => SH('Cómo leer').rows.some((r) => r[0] === w)));
t('lenguaje claro: sin paréntesis dentro de paréntesis', !/\([^()]*\([^()]*\)[^()]*\)/.test(book.sheets.map(txt).join('|').replace(/V1 \(como \d{4}\)|V2 \(suavizada\)/g, 'Vx')));
t('lenguaje claro: los cambios dicen si son más o menos', /(más|menos|igual) que 2026/.test(txt(SH('Resumen'))));
t('lenguaje claro: cada nota tiene a lo más ~30 palabras por oración', book.sheets.concat(bookD.sheets).every((x) => x.rows.flat().every((c) => !(c && typeof c === 'object' && (c.f === 'note' || c.f === 'wrap') && typeof c.v === 'string' && c.v.split(/(?<=[.:])\s+/).some((o) => o.split(/\s+/).length > 32)))));
if (ctx.FP.xlsxWriter) {
  const bytes = ctx.FP.xlsxWriter.build(book);
  t('el libro se arma como .xlsx (ZIP)', bytes.length > 2000 && bytes[0] === 0x50 && bytes[1] === 0x4b);
  if (process.argv[2]) { fs.writeFileSync(process.argv[2], Buffer.from(bytes)); console.log('escrito', process.argv[2]); }
} else t('xlsxWriter disponible', false);
console.log(`\n${n - bad}/${n} OK`); process.exit(bad ? 1 : 0);
