// Estacionalidad: usa Histórico + Venta real, reconoce el mismo evento aunque cambie de fecha y de año en el nombre,
// respalda festivos con pocas muestras en «Festivo (general)» y compara temporadas cortas contra otras del mismo mes.   node tools/test-estacionalidad-fuentes.js
const fs = require('fs'), vm = require('vm');
const html = fs.readFileSync('index.html', 'utf8');
const srcs = [...html.matchAll(/<script src="(js\/[^"?]+)/g)].map((m) => m[1]).filter((f) => !/js\/(ui|app|export|worker)/.test(f));
const ctx = { console, Math, Date, JSON, Map, Set, Intl, Number, String, Array, Object, RegExp, Error, Promise, setTimeout, clearTimeout, parseFloat, isNaN, Symbol, Uint8Array, TextEncoder };
ctx.globalThis = ctx; ctx.window = undefined; vm.createContext(ctx);
srcs.forEach((f) => vm.runInContext(fs.readFileSync(f, 'utf8'), ctx, { filename: f }));
const FP = ctx.FP, S = FP.seasonality, PE = FP.planning; let bad = 0;
const t = (n, c, d) => { console.log((c ? '✔ ' : '✘ ') + n + (!c && d !== undefined ? ' — ' + JSON.stringify(d) : '')); if (!c) bad++; };
const cfg = S.effectiveConfig({ tuneMode: 'manual' });  // las pruebas de abajo fijan k y mínimos; la selección automática se prueba al final
const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const rec = (type, date, value, extra = {}, observed = true) => ({
  key: `${date}|ecommerce|${type}`, date, channel: 'ecommerce', dayType: extra.event ? 'event' : extra.holiday ? 'holiday' : 'regular', event: null, holiday: null, season: null,
  metrics: { revenue: { value, source: observed ? 'observed' : 'missing' }, orders: { value: 1, source: 'observed' }, trafficVolume: { value: 10, source: 'observed' } }, ...extra });
// año completo de 100 por día; `tag(date)` devuelve { mult, event, holiday, season }
const year = (type, y, tag = () => ({})) => {
  const out = []; for (let d = new Date(Date.UTC(y, 0, 1)); d.getUTCFullYear() === y; d = new Date(d.getTime() + 86400000)) {
    const date = iso(y, d.getUTCMonth() + 1, d.getUTCDate()), { mult = 1, ...x } = tag(date); out.push(rec(type, date, 100 * mult, x)); } return out; };
const prof = (records, target) => S.buildChannelProfile(records, 'ecommerce', cfg, target);

// 1) el nombre identifica al evento, no el año ni la fecha
t('«Hot Sale 2025» y «Hot Sale» tienen la misma llave', S.keyOf('Hot Sale 2025') === S.keyOf('Hot Sale') && S.keyOf('Hot Sale') === 'hot sale');
t('un nombre sin año no cambia', S.keyOf('Black Friday') === 'black friday' && S.keyOf('Día de Muertos') === 'dia de muertos');
const hot = (y, a) => (d) => (d >= iso(y, 5, a) && d <= iso(y, 5, a + 2) ? { mult: 1.5, event: y === 2025 ? 'Hot Sale 2025' : 'Hot Sale' } : {});
const pHot = prof([...year('historical', 2024, hot(2024, 15)), ...year('historical', 2025, hot(2025, 26))], 2026).events['event:hot sale'];
t('el mismo evento en fechas distintas (15 y 26 de mayo) y con año en el nombre se junta en un solo grupo', pHot && pHot.samples === 6 && pHot.years.join() === '2024,2025', pHot);
t('su factor observado es ≈1.5', pHot && Math.abs(pHot.raw - 1.5) < 0.05, pHot && pHot.raw);

// 2) Histórico + Venta real
const store = FP.dataStore.createStore();
store.historical.records.push(...year('historical', 2025));
store.actual.records.push(...year('actual', 2026), rec('actual', '2025-03-03', 999));          // un día de 2025 también en Venta real: gana la real
const src = S.sourceRecords(store, cfg);
const d0303 = src.filter((r) => r.date === '2025-03-03');
t('un día en Histórico y en Venta real cuenta una sola vez y gana la Venta real', d0303.length === 1 && d0303[0].metrics.revenue.value === 999 && d0303[0].key.endsWith('|actual'), d0303);
t('se suman los días de las dos cargas', src.length === 365 + 365, src.length);
t('con la opción apagada solo se usa el Histórico', S.sourceRecords(store, S.effectiveConfig({ includeActualHistory: false })).length === 365);
const st2 = FP.dataStore.createStore(); st2.historical.records.push(rec('historical', '2025-05-05', 100)); st2.actual.records.push(rec('actual', '2025-05-05', 0, {}, false));
t('una fila de Venta real sin venta observada no tapa el dato del Histórico', S.sourceRecords(st2, cfg).filter((r) => r.date === '2025-05-05').some((r) => r.metrics.revenue.source === 'observed'));
const p27 = S.buildProfiles(S.sourceRecords(store, cfg), cfg, 2027).ecommerce;
t('para planear 2027 entran 2025 (Histórico) y 2026 (Venta real)', p27.sources.historical === 365 - 1 && p27.sources.actual === 365 + 1 && p27.years.join() === '2025,2026', p27.sources);
const p26 = S.buildProfiles(S.sourceRecords(store, cfg), cfg, 2026).ecommerce;
t('para planear 2026 la Venta real de 2026 no entra (es del año planeado)', p26.years.join() === '2025', p26.years);

// 3) festivos de 1 día por año: mínimo propio de 2 días y encogimiento k = 1 (eventos y temporadas siguen con 3 y k = 6)
const nav = (y) => (d) => (d === iso(y, 12, 25) ? { mult: 0.2, holiday: 'Navidad' } : d === iso(y, 1, 1) ? { mult: 0.4, holiday: 'Año Nuevo' } : d === iso(y, 11, 2) ? { mult: 0.5, holiday: 'Día de Muertos' } : {});
const h2 = prof([...year('historical', 2024, nav(2024)), ...year('historical', 2025, nav(2025))], 2027);
const h3 = prof([...year('historical', 2024, nav(2024)), ...year('historical', 2025, nav(2025)), ...year('actual', 2026, nav(2026))], 2027);
const n2 = h2.events['holiday:navidad'];
t('Navidad con 2 años (2 días): ya se aplica (mínimo de festivos = 2)', n2.applied && n2.samples === 2 && n2.confidence === 'sufficient', n2);
t('con k = 1 el factor de 2 días sigue de cerca lo observado (0.2): 0.2 + 0.8 × 1/3 ≈ 0.47', Math.abs(n2.factor - (1 + (n2.raw - 1) * 2 / 3)) < 1e-9 && n2.factor < 0.5, { raw: n2.raw, factor: n2.factor });
const cfgViejo = S.effectiveConfig({ holidayShrinkageK: 6, holidayMinSamples: 3 });
const hViejo = S.buildChannelProfile([...year('historical', 2024, nav(2024)), ...year('historical', 2025, nav(2025))], 'ecommerce', cfgViejo, 2027).events['holiday:navidad'];
t('con los valores anteriores (k = 6, mínimo 3) esos 2 días no se aplicaban', !hViejo.applied && hViejo.confidence === 'insufficient', hViejo);
const cfg1d = S.effectiveConfig({ holidayMinSamples: 1 });
const h1 = S.buildChannelProfile(year('historical', 2025, nav(2025)), 'ecommerce', cfg1d, 2027).events['holiday:navidad'];
t('el mínimo de festivos se puede bajar a 1 día', h1.applied && h1.samples === 1, h1);
// eventos: se conservan mínimo 3 y k = 6
const ev2 = prof([...year('historical', 2024, hot(2024, 15)).slice(0, 0), ...year('historical', 2024, (d) => (d === iso(2024, 5, 15) || d === iso(2024, 5, 16) ? { mult: 1.5, event: 'Hot Sale' } : {})), ...year('historical', 2025, (d) => (d === iso(2025, 5, 15) ? { mult: 1.5, event: 'Hot Sale' } : {}))], 2027).events['event:hot sale'];
t('un evento con 3 días sigue encogido con k = 6 (3 / 9 del efecto)', ev2.applied && ev2.samples === 3 && Math.abs(ev2.factor - (1 + (ev2.raw - 1) * 3 / 9)) < 1e-9, ev2);
const ev2b = prof([...year('historical', 2024, (d) => (d === iso(2024, 5, 15) ? { mult: 1.5, event: 'Hot Sale' } : {})), ...year('historical', 2025, (d) => (d === iso(2025, 5, 15) ? { mult: 1.5, event: 'Hot Sale' } : {}))], 2027).events['event:hot sale'];
t('un evento con 2 días sigue sin aplicarse (mínimo 3 solo cambia en festivos)', !ev2b.applied && ev2b.confidence === 'insufficient', ev2b);
t('Navidad con 3 años (3 días): se aplica', h3.events['holiday:navidad'].applied && h3.events['holiday:navidad'].factor < 0.8, h3.events['holiday:navidad']);

// 4) respaldo en «Festivo (general)»
const rara = (d) => (d === iso(2025, 3, 3) ? { mult: 0.5, holiday: 'Festivo raro' } : nav(2025)(d));
const pr = prof([...year('historical', 2024, nav(2024)), ...year('historical', 2025, rara)], 2027);
const gen = pr.events['holiday:*'];
const w = PE.dayWeight('2027-03-03', { holiday: 'Festivo raro' }, pr, ['events'], cfg);
t('hay factor general de festivos aplicado', gen && gen.applied && gen.factor < 0.8, gen);
t('un festivo con una sola muestra usa el factor general (antes quedaba en 1)', Math.abs(w.factors.event - gen.factor) < 1e-9 && w.factors.event < 0.8, { event: w.factors.event, general: gen && gen.factor });
t('su nota lo dice', /Festivo \(general\)/.test(pr.events['holiday:festivo raro'].note || ''), pr.events['holiday:festivo raro'].note);
const w2 = PE.dayWeight('2027-12-25', { holiday: 'Navidad' }, h3, ['events'], cfg);
t('un festivo con muestras suficientes usa su propio factor, no el general', Math.abs(w2.factors.event - h3.events['holiday:navidad'].factor) < 1e-9);

// 5) temporadas: todas las fechas llevan temporada en el calendario
const seas = (d) => { const m = +d.slice(5, 7), day = +d.slice(8, 10);
  if (m === 1 && day >= 2) return { season: 'Cuesta de enero' };
  if (m === 6 || (m === 7 && day <= 21)) return { season: 'Temporada de calor' };
  if (m === 7) return { mult: 1.3, season: 'Vacaciones de verano' }; return {}; };
const ps = prof([...year('historical', 2024, seas), ...year('historical', 2025, seas)], 2026).seasons;
const vv = ps['season:vacaciones de verano'], calor = ps['season:temporada de calor'], cu = ps['season:cuesta de enero'];
t('una temporada corta (10 días) se compara contra otra temporada del mismo mes y se aplica (antes «No aplica»)', vv.applied && vv.raw > 1.25 && vv.raw < 1.35 && vv.factor > 1.05, vv);
t('una temporada larga (51 días seguidos) no se aplica por día: ya está en el peso mensual', !calor.applied && /seguidos/.test(calor.note), calor);
t('la «Cuesta de enero» (todo el mes) tampoco', !cu.applied && cu.note, cu);


// 7) selección automática: elige k con un año fuera; se queda con lo configurado si no hay mejora clara o hay pocos datos
const cfgA = S.effectiveConfig({});
t('por defecto la selección es automática', cfgA.tuneMode === 'auto' && S.effectiveConfig({ tuneMode: 'manual' }).tuneMode === 'manual');
let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const mkEntries = (nGroups, years, f) => { const out = []; for (let g = 0; g < nGroups; g++) for (const y of years) out.push({ key: `holiday:f${g}`, name: `F${g}`, year: y, ratio: f(g, y) }); return out; };
// festivos con un efecto fijo por festivo (0.3 … 0.9) y casi sin ruido: lo mejor es NO encoger (k bajo)
const fijo = (g) => 0.3 + 0.06 * g;
const eFijo = mkEntries(10, [2023, 2024, 2025], (g) => fijo(g) + (rnd() - 0.5) * 0.02);
eFijo.push(...eFijo.map((e) => ({ ...e, key: 'holiday:*', name: 'Festivo (general)' })));
const rA = S.tuneOne(eFijo, 'holiday', S.effectiveConfig({ holidayShrinkageK: 6, holidayMinSamples: 3 }));
t('con efecto estable y k = 6 configurado, el automático baja el encogimiento', rA.changed && rA.k <= 2 && rA.maeChosen < rA.maeDefault, rA);
// festivos que son puro ruido alrededor de 1: lo mejor es encoger mucho o no ajustar
const eRuido = mkEntries(10, [2023, 2024, 2025], () => 1 + (rnd() - 0.5) * 1.6);
eRuido.push(...eRuido.map((e) => ({ ...e, key: 'holiday:*', name: 'Festivo (general)' })));
const rB = S.tuneOne(eRuido, 'holiday', S.effectiveConfig({ holidayShrinkageK: 0.5, holidayMinSamples: 1, tuneMargin: 0.05 }));
t('con el margen normal (10 %), una mejora pequeña por ruido NO cambia nada', !S.tuneOne(eRuido, 'holiday', S.effectiveConfig({ holidayShrinkageK: 0.5, holidayMinSamples: 1 })).changed);
t('con puro ruido y k = 0.5 configurado, el automático sube el encogimiento', rB.changed && rB.k >= 2 && rB.maeChosen < rB.maeDefault, rB);
t('con un solo año no se puede probar y se conserva lo configurado', !S.tuneOne(eFijo.filter((e) => e.year === 2025), 'holiday', cfgA).changed);
t('con pocos días para probar se conserva lo configurado', (() => { const r = S.tuneOne(mkEntries(2, [2024, 2025], (g) => fijo(g)), 'holiday', S.effectiveConfig({ holidayShrinkageK: 6 })); return !r.changed && /Solo \d+ días/.test(r.reason); })());
t('si lo configurado ya es lo mejor no cambia nada', (() => { const r = S.tuneOne(eFijo, 'holiday', S.effectiveConfig({ holidayShrinkageK: 0.5, holidayMinSamples: 2 })); return !r.changed; })());
// integración: el perfil trae el detalle y usa los valores elegidos
const pAuto = S.buildChannelProfile([...year('historical', 2023, nav(2023)), ...year('historical', 2024, nav(2024)), ...year('historical', 2025, nav(2025))], 'ecommerce', cfgA, 2027);
t('el perfil trae el detalle de la selección automática (3 tipos)', pAuto.tuning.mode === 'auto' && ['holiday', 'event', 'season'].every((k) => pAuto.tuning.detail[k]), pAuto.tuning);
const pMan = S.buildChannelProfile([...year('historical', 2023, nav(2023)), ...year('historical', 2024, nav(2024))], 'ecommerce', cfg, 2027);
t('en manual el perfil lo indica y no hay detalle', pMan.tuning.mode === 'manual' && !Object.keys(pMan.tuning.detail).length);
// el k elegido llega a los factores
const cfgFuerte = S.effectiveConfig({ eventShrinkageK: 0.5, eventMinSamples: 2, tuneMode: 'manual' });
const cfgDebil = S.effectiveConfig({ eventShrinkageK: 1e9, tuneMode: 'manual' });
const evTest = year('historical', 2024, (d) => (d === iso(2024, 5, 15) || d === iso(2024, 5, 16) ? { mult: 1.5, event: 'Hot Sale' } : {}));
const f1 = S.buildChannelProfile([...evTest, ...year('historical', 2025, (d) => (d === iso(2025, 5, 15) ? { mult: 1.5, event: 'Hot Sale' } : {}))], 'ecommerce', cfgFuerte, 2027).events['event:hot sale'];
const f2 = S.buildChannelProfile([...evTest, ...year('historical', 2025, (d) => (d === iso(2025, 5, 15) ? { mult: 1.5, event: 'Hot Sale' } : {}))], 'ecommerce', cfgDebil, 2027).events['event:hot sale'];
t('eventShrinkageK propio por tipo: k bajo deja el factor cerca de lo observado y «sin ajuste» lo deja en 1', f1.applied && f1.factor > 1.3 && Math.abs(f2.factor - 1) < 1e-6, { f1: f1.factor, f2: f2.factor });

// 8) fase 2: día de la semana, día del mes y peso mensual
const ruidoAnio = (y, sd) => { const out = []; for (let d = new Date(Date.UTC(y, 0, 1)); d.getUTCFullYear() === y; d = new Date(d.getTime() + 86400000)) out.push(rec('historical', iso(y, d.getUTCMonth() + 1, d.getUTCDate()), 100 * (1 + (rnd() - 0.5) * sd))); return out; };
const sin3 = [...ruidoAnio(2023, 0.4), ...ruidoAnio(2024, 0.4), ...ruidoAnio(2025, 0.4)];
const pRuido = S.buildChannelProfile(sin3, 'ecommerce', S.effectiveConfig({ calendarEvidenceZ: 0.1, calendarShrinkageK: 0 }), 2026);
t('día del mes: con puro ruido, aunque sea permisivo, una mejora pequeña (< 10 %) NO cambia nada', !pRuido.tuning.detail.dom.changed, pRuido.tuning.detail.dom);
// con un efecto real (el día 1 vende el doble) y el factor por día del mes apagado (z enorme), el automático lo enciende
const conEfecto = [2023, 2024, 2025].flatMap((y) => ruidoAnio(y, 0.2).map((r) => (r.date.endsWith('-01') ? { ...r, metrics: { ...r.metrics, revenue: { ...r.metrics.revenue, value: r.metrics.revenue.value * 2 } } } : r)));
const pEf = S.buildChannelProfile(conEfecto, 'ecommerce', S.effectiveConfig({ calendarEvidenceZ: 1e9 }), 2026);
const dm = pEf.tuning.detail.dom;
t('día del mes: con un efecto real y el factor apagado, el automático lo enciende y baja el error', dm.changed && dm.maeChosen < dm.maeDefault && pEf.calendar.significantDays >= 10, { dm, sig: pEf.calendar.significantDays });
t('el panel recibe monthly, dow y dom además de festivos, eventos y temporadas', ['monthly', 'dow', 'dom', 'holiday', 'event', 'season'].every((k) => pRuido.tuning.detail[k] && pRuido.tuning.detail[k].valueText), Object.keys(pRuido.tuning.detail));
const dw = pRuido.tuning.detail.dow;
t('día de la semana: con datos sin patrón no cambia nada raro y reporta su error', dw.nObs > 200 && dw.maeDefault > 0 && typeof dw.reason === 'string', dw);
const dw1 = S.buildChannelProfile(ruidoAnio(2025, 0.4), 'ecommerce', cfgA, 2026).tuning.detail.dow;
t('con un solo año no se prueba día de la semana', !dw1.changed && /2 años/.test(dw1.reason), dw1);
const mo2 = S.buildChannelProfile([...ruidoAnio(2024, 0.2), ...ruidoAnio(2025, 0.2)], 'ecommerce', cfgA, 2026).tuning.detail.monthly;
t('peso mensual con menos de 3 años completos: se avisa que se probará después', !mo2.changed && /3 años completos/.test(mo2.reason), mo2);
const cuatro = [...ruidoAnio(2021, 0.2), ...ruidoAnio(2022, 0.2), ...ruidoAnio(2023, 0.2), ...ruidoAnio(2024, 0.2)];
const mo = S.buildChannelProfile(cuatro, 'ecommerce', cfgA, 2026).tuning.detail.monthly;
t('peso mensual con 4 años completos sí se prueba', mo.nObs >= 24 && mo.maeDefault > 0 && mo.table.length === 3, mo);
const mMean = S.buildChannelProfile(cuatro, 'ecommerce', S.effectiveConfig({ tuneMode: 'manual', monthlyMethod: 'mean' }), 2026).monthly.index;
const mRob = S.buildChannelProfile(cuatro, 'ecommerce', S.effectiveConfig({ tuneMode: 'manual' }), 2026).monthly.index;
t('el método mensual configurado cambia el índice (promedio simple ≠ robusto)', mMean.some((v, i) => Math.abs(v - mRob[i]) > 1e-9));

console.log(bad ? `${bad} falla(s)` : 'Todo bien'); process.exit(bad ? 1 : 0);
