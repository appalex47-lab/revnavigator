/**
 * projection.js — Proyección del año siguiente: base del año actual, meta propuesta (objetivo) y proyección (lo que esperamos).
 * Todo es JavaScript determinístico: ningún número sale de la IA.
 *
 * Reglas (decisiones del usuario):
 *  - La BASE es el cierre estimado del año: los meses ya cerrados salen del real; los que faltan (o no tienen cobertura suficiente)
 *    se toman del MISMO mes del año anterior. Un mes parcial (p. ej. octubre con 2 días de venta) no se usa a medias.
 *  - La META (objetivo) crece sobre el monto TOTAL: meta = base total × (1 + g). Se reparte por canal según su participación
 *    (por defecto, la de la base; editable). El crecimiento por canal es un resultado, no un dato de entrada.
 *  - La PROYECCIÓN (lo que esperamos) aplica a cada canal el ritmo de su ventana (por defecto los últimos 2 meses cerrados; la calibración puede elegir 3, 6 o 12) contra los mismos meses del año anterior.
 *  - La META PERSONALIZADA es opcional: una cifra exacta que te piden (o un % exacto sobre la base). Convive con la propuesta: tú eliges cuál usas
 *    («use»). La proyección sigue saliendo de los datos y no cambia; solo cambia contra qué meta se mide la brecha y qué meta se reparte/guarda.
 *  - La BRECHA es meta − proyección; «qué tendría que pasar» dice cuánto subiría, por separado, el volumen, el CR o el AOV para cerrarla.
 * Una proyección es una estimación con reglas, no un pronóstico estadístico: depende de que el ritmo reciente se mantenga.
 */
(function (root) {
  'use strict';
  const FP = (root.FP = root.FP || {});
  const C = () => FP.config;
  const S = () => FP.dataStore;
  const fin = (v) => typeof v === 'number' && isFinite(v);
  const MIN_COVERAGE = 0.9;      // un mes cuenta como cerrado con al menos 90 % de sus días con venta
  const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  const ymKey = (y, m) => `${y}-${String(m).padStart(2, '0')}`;
  const monthEnd = (y, m) => `${ymKey(y, m)}-${String(daysIn(y, m)).padStart(2, '0')}`;
  const cellValue = (c) => (c && (c.source === 'observed' || c.source === 'calculated') && fin(c.value) ? c.value : null);

  /** Lee una cifra escrita a mano: «464,545,315», «464.545.315», «$464 545 315», «464.5M», «464 millones». Devuelve pesos enteros (> 0) o null. */
  function parseAmount(text) {
    if (typeof text === 'number') return fin(text) && text > 0 ? Math.round(text) : null;
    let s = String(text === undefined || text === null ? '' : text).trim().toLowerCase().replace(/[$\s]/g, '').replace(/mxn|pesos?|m\.n\./g, '');
    if (!s) return null;
    let mult = 1; const mm = s.match(/^(.*?)(millones|millon|mdp|mm|m)$/);
    if (mm) { mult = 1e6; s = mm[1]; }
    if (!/^\d[\d.,]*$/.test(s)) return null;
    let n;
    if (mult > 1) n = Number(s.replace(',', '.'));                                  // «464.5M» o «464,5M»: el separador es decimal
    else if (/^\d{1,3}(\.\d{3})+$/.test(s)) n = Number(s.replace(/\./g, ''));     // «464.545.315»: puntos de miles
    else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) n = Number(s.replace(/,/g, '')); // «464,545,315»
    else n = Number(s.replace(',', '.'));
    n = n * mult;
    return fin(n) && n >= 1 ? Math.round(n) : null;
  }

  /**
   * Agrega venta, pedidos y volumen por canal y mes (histórico + venta real; la venta real manda sobre el histórico).
   * En caché por firma de los datos: no se recalcula al cambiar el crecimiento ni las participaciones.
   */
  function collect(store) {
    return S().cached(store, 'projection:monthly', ['historical', 'actual'], () => {
      const days = new Map(); let quarantined = 0;
      ['historical', 'actual'].forEach((t) => S().resolveLatest(store, t).forEach((r) => {
        if (!r.date || !r.channel) return;
        const rev = cellValue(r.metrics && r.metrics.revenue);
        if (r.metrics && r.metrics.revenue && r.metrics.revenue.source === 'quarantined') quarantined++;
        if (rev === null) { days.delete(`${r.date}|${r.channel}`); return; }
        days.set(`${r.date}|${r.channel}`, { date: r.date, channel: r.channel, revenue: rev, orders: cellValue(r.metrics.orders), traffic: cellValue(r.metrics.trafficVolume) });
      }));
      const m = new Map();
      days.forEach((d) => {
        const k = `${d.channel}|${d.date.slice(0, 7)}`;
        const a = m.get(k) || { revenue: 0, orders: 0, traffic: 0, days: 0, ordersDays: 0 };
        a.revenue += d.revenue; a.days++;
        if (d.orders !== null && d.traffic !== null && d.traffic > 0) { a.orders += d.orders; a.traffic += d.traffic; a.ordersDays++; }
        m.set(k, a);
      });
      return { months: m, quarantined, hasData: m.size > 0 };
    });
  }

  /** ¿Se puede usar este mes como real? Debe haber terminado y tener cobertura. */
  function monthInfo(data, ch, y, m, today) {
    const a = data.months.get(`${ch}|${ymKey(y, m)}`);
    const total = daysIn(y, m);
    const ended = monthEnd(y, m) <= today;
    const coverage = a ? a.days / total : 0;
    return { a, total, ended, coverage, usable: Boolean(a) && ended && coverage >= MIN_COVERAGE };
  }

  /** Meses cerrados con cobertura por canal: { canal: { idx: venta } } con idx = año × 12 + mes − 1 (lo que usa la calibración). */
  function series(store, today) {
    const data = collect(store), t = today || FP.calendar.toISODate(new Date()), out = {};
    C().channelIds.forEach((ch) => { out[ch] = {}; });
    data.months.forEach((a, k) => {
      const [ch, ym] = k.split('|'); if (!out[ch]) return;
      const y = +ym.slice(0, 4), m = +ym.slice(5, 7), info = monthInfo(data, ch, y, m, t);
      if (info.usable) out[ch][y * 12 + m - 1] = a.revenue;
    });
    return out;
  }

  /** Base de un canal: 12 meses del año base (real o, si faltan, del año anterior) y los dos últimos meses cerrados contra el año anterior. */
  function channelBase(data, ch, baseYear, today) {
    const months = []; let rev = 0, ord = 0, trf = 0, nReal = 0, nPrior = 0, nMissing = 0;
    for (let m = 1; m <= 12; m++) {
      const cur = monthInfo(data, ch, baseYear, m, today), prev = monthInfo(data, ch, baseYear - 1, m, today);
      let src = 'missing', pick = null, note = '';
      if (cur.usable) { src = 'real'; pick = cur.a; if (cur.coverage < 1) note = `${cur.total - cur.a.days} días sin dato`; nReal++; }
      else if (prev.usable) {
        src = 'prior_year'; pick = prev.a; nPrior++;
        note = cur.a && !cur.ended ? `mes en curso (${cur.a.days} de ${cur.total} días): se usa ${baseYear - 1} completo` : cur.a ? `cobertura de ${Math.round(cur.coverage * 100)} %: se usa ${baseYear - 1}` : `sin dato de ${baseYear}: se usa ${baseYear - 1}`;
      } else { nMissing++; note = `sin dato de ${baseYear} ni de ${baseYear - 1}`; }
      const v = pick ? pick.revenue : 0;
      rev += v; if (pick) { ord += pick.orders; trf += pick.traffic; }
      months.push({ month: m, key: ymKey(baseYear, m), label: MONTHS[m - 1], revenue: v, orders: pick ? pick.orders : 0, traffic: pick ? pick.traffic : 0, source: src, note, coverage: cur.coverage });
    }
    // últimos 2 meses cerrados del año base contra los mismos meses del año anterior
    const closed = months.filter((x) => x.source === 'real').slice(-2);
    let last2 = null;
    if (closed.length === 2) {
      const prevs = closed.map((x) => monthInfo(data, ch, baseYear - 1, x.month, today));
      if (prevs.every((p) => p.usable)) {
        const cur = closed.reduce((s, x) => s + x.revenue, 0), prev = prevs.reduce((s, p) => s + p.a.revenue, 0);
        last2 = { months: closed.map((x) => x.key), labels: closed.map((x) => x.label), cur, prev, yoy: prev > 0 ? cur / prev - 1 : null };
      }
    }
    return { id: ch, months, revenue: rev, orders: ord, traffic: trf, cr: trf > 0 ? ord / trf : null, aov: ord > 0 ? rev / ord : null, nReal, nPrior, nMissing, last2 };
  }

  /** Ritmo de una ventana de w meses consecutivos (la que termina en el último mes cerrado del canal) contra el año anterior. Solo para w ≠ 2 (w = 2 usa la regla original). */
  function windowLast(ser, w) {
    const ks = Object.keys(ser || {}).map(Number); if (!ks.length) return null;
    const T = Math.max(...ks); let cur = 0, prev = 0;
    for (let i = T - w + 1; i <= T; i++) { if (!(typeof ser[i] === 'number') || !(typeof ser[i - 12] === 'number')) return null; cur += ser[i]; prev += ser[i - 12]; }
    if (!(prev > 0)) return null;
    const lbl = []; for (let i = T - w + 1; i <= T; i++) lbl.push(MONTHS[i % 12]);
    return { months: [], labels: w > 3 ? [lbl[0], lbl[lbl.length - 1]] : lbl, span: w, cur, prev, yoy: cur / prev - 1 };
  }

  /** Reparte `total` en partes enteras que suman exacto, según `weights`. */
  function split(total, weights) {
    const sum = weights.reduce((a, b) => a + b, 0);
    const w = sum > 0 ? weights : weights.map(() => 1);
    return FP.distribution.distributeTarget(Math.round(total), w, { decimals: 0 });
  }

  /**
   * Forma «versión 2» de los 12 meses de la meta (solo la meta; la proyección no cambia).
   *  1) Suavizado `smooth` (0 a 1): mezcla la forma de la base con una forma pareja (peso de cada mes = sus días del año objetivo).
   *     0 = igual que la base, 1 = totalmente pareja.
   *  2) Tope `q4Cap` (fracción del año, p. ej. 0.30) para octubre-diciembre: si el 4.º trimestre pesa más, se baja a ese tope
   *     y lo que sobra se reparte en los otros 9 meses en proporción a su peso. Si ya pesa menos, no se toca.
   * Devuelve pesos que suman 1. Pesos de entrada inválidos (suma 0) → forma pareja.
   */
  function shapeV2(weights, { q4Cap = null, smooth = 0, year = 2027 } = {}) {
    const sum = weights.reduce((a, b) => a + (b > 0 ? b : 0), 0);
    const flat = Array.from({ length: 12 }, (_, i) => daysIn(year, i + 1)); const fs = flat.reduce((a, b) => a + b, 0);
    const base = sum > 0 ? weights.map((x) => (x > 0 ? x : 0) / sum) : flat.map((x) => x / fs);
    const sm = fin(smooth) ? Math.min(1, Math.max(0, smooth)) : 0;
    let w = base.map((x, i) => (1 - sm) * x + sm * (flat[i] / fs));
    if (fin(q4Cap) && q4Cap > 0 && q4Cap < 1) {
      const q4 = w[9] + w[10] + w[11];
      if (q4 > q4Cap) {
        const rest = 1 - q4, k4 = q4Cap / q4, kr = rest > 0 ? (1 - q4Cap) / rest : 0;
        w = w.map((x, i) => (i >= 9 ? x * k4 : rest > 0 ? x * kr : (1 - q4Cap) / 9));
      }
    }
    return w;
  }
  const q4Of = (w) => { const s = w.reduce((a, b) => a + b, 0); return s > 0 ? (w[9] + w[10] + w[11]) / s : null; };

  /**
   * @param {object} store
   * @param {{ baseYear:number, growth:number, shares?:object|null, today?:string, forecastRun?:object|null, calibration?:object|null }} o
   *   `calibration` = { windows:{canal:2|3|6|12}, shareMethod, shapeMethod } (ver projectionCalibration); sin él, la regla original.
   *   `custom` = { amount } (cifra exacta) o { growth } (% exacto sobre la base) y `use` = 'proposed' | 'custom' (por defecto 'proposed'):
   *   sin `custom`, o con use ≠ 'custom', todo sale idéntico a antes.
   *   `shape` = { mode:'v1'|'v2', q4Cap, smooth }: forma de los 12 meses de la META (v1 = la de hoy, por defecto; v2 = suavizada y con tope al 4.º trimestre). Cada mes trae `meta` (la versión en uso), `metaV1` y `metaV2`.
   */
  function build(store, o) {
    const baseYear = o.baseYear, targetYear = baseYear + 1, g = o.growth;
    const today = o.today || FP.calendar.toISODate(new Date());
    const data = collect(store);
    const chIds = C().channelIds, label = (id) => (C().channels.find((c) => c.id === id) || { label: id }).label;
    const empty = { baseYear, targetYear, growth: g, today, hasData: data.hasData, channels: [], notes: [], warnings: [] };
    if (!data.hasData) return empty;
    const PC = FP.projectionCalibration, cal = PC ? PC.normParams(o.calibration, chIds) : null, ser = cal ? series(store, today) : null;
    const chans = chIds.map((id) => {
      const c = { ...channelBase(data, id, baseYear, today), label: label(id) }, w = cal ? cal.windows[id] : 2;
      c.window = w;
      if (w !== 2) { const wl = windowLast(ser[id], w); c.last2 = wl; }   // sin ventana comparable queda null y el aviso lo dice
      return c;
    });
    const used = chans.filter((c) => c.revenue > 0);
    if (!used.length) {
      // hay venta, pero ningún mes cuenta: se explica cuál es la situación para no decir «no hay venta» cuando sí la hay
      const partial = []; data.months.forEach((a, k) => { const [ch, ym] = k.split('|'); const [y, m] = ym.split('-').map(Number); if (y === baseYear && a.days > 0) partial.push({ channel: ch, key: ym, days: a.days, total: daysIn(y, m) }); });
      return { ...empty, hasData: false, noBase: true, partialMonths: partial };
    }
    const baseTotal = chans.reduce((s, c) => s + c.revenue, 0);

    // ---- meta (objetivo): crece sobre el total y se reparte por participación ----
    const wDefault = chans.map((c) => c.revenue);
    let weights = wDefault, sharesCustom = false;
    if (o.shares) {
      const arr = chIds.map((id) => (fin(o.shares[id]) ? o.shares[id] : null));
      const sum = arr.reduce((a, b) => a + (b || 0), 0);
      if (arr.every((v) => v !== null) && Math.abs(sum - 100) < 0.05) { weights = arr; sharesCustom = true; }
    }
    const proposedTotal = Math.round(baseTotal * (1 + g));
    const cu = o.custom || null; let customTotal = null;
    if (cu) { const a = cu.amount !== undefined && cu.amount !== null && cu.amount !== '' ? parseAmount(cu.amount) : (fin(cu.growth) ? Math.round(baseTotal * (1 + cu.growth)) : null); customTotal = a && a > 0 ? a : null; }
    const useCustom = o.use === 'custom' && customTotal !== null;
    const metaTotal = useCustom ? customTotal : proposedTotal;      // la meta en uso: la que se reparte, se compara y se guarda
    const metaCh = split(metaTotal, weights);

    // ---- proyección: ritmo de los últimos 2 meses cerrados, por canal ----
    const warnings = [], notes = [];
    const projCh = chans.map((c) => {
      const raw = c.last2 && fin(c.last2.yoy) ? c.last2.yoy : 0, gr = PC ? PC.capGrowth(raw) : raw, capped = gr !== raw, wTxt = c.window === 2 ? 'dos meses' : `${c.window} meses`;
      if (!(c.last2 && fin(c.last2.yoy)) && c.revenue > 0) warnings.push(`${c.label}: no hay ${wTxt} cerrados comparables contra ${baseYear - 1}; su proyección es igual a la base (0 % de crecimiento).`);
      if (c.last2 && fin(c.last2.yoy) && Math.abs(c.last2.yoy) > 0.4 && !capped) warnings.push(`${c.label}: los últimos ${c.window} meses (${c.window === 2 ? c.last2.labels.join(' y ') : `${c.last2.labels[0]} a ${c.last2.labels[c.last2.labels.length - 1]}`}) cambiaron ${(c.last2.yoy * 100).toFixed(1)} % contra ${baseYear - 1}; el ritmo puede ser atípico antes de proyectarlo todo el año.`);
      if (capped) warnings.push(`${c.label}: el ritmo medido (${raw > 0 ? '+' : ''}${(raw * 100).toFixed(1)} %) queda fuera del rango de ${PC.MIN_GROWTH * 100} % a +${PC.MAX_GROWTH * 100} % que se acepta para proyectar un año (un ritmo de pocos meses no suele sostenerse 12); se proyecta con ${gr > 0 ? '+' : ''}${(gr * 100).toFixed(0)} %.`);
      return { growth: gr, raw, capped, amount: Math.round(c.revenue * (1 + gr)) };
    });
    const projTotal = projCh.reduce((s, p) => s + p.amount, 0);

    chans.forEach((c, i) => {
      const prior = c.months.filter((x) => x.source === 'prior_year'), miss = c.months.filter((x) => x.source === 'missing'), gaps = c.months.filter((x) => x.source === 'real' && x.note);
      if (prior.length) notes.push(`${c.label}: ${prior.map((x) => x.label).join(', ')} se toman de ${baseYear - 1} porque ${baseYear} aún no cierra esos meses.`);
      if (miss.length) warnings.push(`${c.label}: ${miss.map((x) => x.label).join(', ')} no tienen dato ni de ${baseYear} ni de ${baseYear - 1}; la base de ese canal queda incompleta y subestimada.`);
      gaps.forEach((x) => warnings.push(`${c.label}: ${x.label} ${baseYear} tiene ${x.note}; su real está incompleto y la base queda algo subestimada.`));
    });
    if (data.quarantined) notes.push(`${data.quarantined} valor${data.quarantined === 1 ? '' : 'es'} de venta en cuarentena no suman en la base (Calidad de datos → Cuarentena).`);

    // ---- cierre estimado de Pacing, solo como comparación ----
    const fr = o.forecastRun;
    const closeOf = (series) => { const a = series && series.annual && series.annual.forecast; return a && fin(a.revenue) ? a.revenue : null; };
    const forecastClose = fr ? { total: closeOf(fr.total), byChannel: Object.fromEntries(chIds.map((id) => [id, closeOf(fr.channels && fr.channels[id])])) } : null;

    // ---- brecha y «qué tendría que pasar» ----
    const rows = chans.map((c, i) => {
      const gap = metaCh[i] - projCh[i].amount, x = projCh[i].amount > 0 ? metaCh[i] / projCh[i].amount - 1 : null;
      return { id: c.id, label: c.label, window: c.window, base: c.revenue, metaShare: metaTotal ? metaCh[i] / metaTotal : null, meta: metaCh[i], metaGrowth: c.revenue > 0 ? metaCh[i] / c.revenue - 1 : null,
        projGrowth: projCh[i].growth, rawGrowth: projCh[i].raw, capped: projCh[i].capped, proj: projCh[i].amount, gap, uplift: x, last2: c.last2, cr: c.cr, aov: c.aov,
        needs: x !== null && x > 0 ? { volumePct: x, crPp: c.cr !== null ? c.cr * x * 100 : null, aovPct: x } : null,
        forecastClose: forecastClose ? forecastClose.byChannel[c.id] : null };
    });
    const upTotal = projTotal > 0 ? metaTotal / projTotal - 1 : null;

    // ---- reparto mensual de referencia (la forma de la base; el plan diario lo genera Planear con su estacionalidad) ----
    const monthly = [];
    const shapeUsed = {};
    const wts = chans.map((c) => {
      const baseW = c.months.map((x) => x.revenue);
      if (!cal || cal.shapeMethod === 'base') { shapeUsed[c.id] = 'base'; return baseW; }
      const yearOf = (y) => { const a = []; for (let m = 1; m <= 12; m++) { const v = ser[c.id][y * 12 + m - 1]; if (typeof v !== 'number') return null; a.push(v); } return a; };
      const r = PC.shapeWeights(cal.shapeMethod, [baseW, yearOf(baseYear - 1), yearOf(baseYear - 2)]);
      shapeUsed[c.id] = r.used; return r.weights;
    });
    const sh = o.shape || null;
    const v2On = Boolean(sh && sh.mode === 'v2');
    const shape = { mode: v2On ? 'v2' : 'v1', q4Cap: sh && fin(sh.q4Cap) ? sh.q4Cap : null, smooth: sh && fin(sh.smooth) ? Math.min(1, Math.max(0, sh.smooth)) : 0 };
    const wV2 = wts.map((w) => shapeV2(w, { q4Cap: shape.q4Cap, smooth: shape.smooth, year: targetYear }));
    const metaV1 = chans.map((c, i) => split(metaCh[i], wts[i]));
    const metaV2 = chans.map((c, i) => split(metaCh[i], wV2[i]));
    const metaM = v2On ? metaV2 : metaV1;
    const projM = chans.map((c, i) => split(projCh[i].amount, wts[i]));
    for (let m = 0; m < 12; m++) {
      const row = { month: m + 1, label: MONTHS[m], byChannel: {} };
      chans.forEach((c, i) => { row.byChannel[c.id] = { base: c.months[m].revenue, source: c.months[m].source, orders: c.months[m].orders, traffic: c.months[m].traffic, meta: metaM[i][m], metaV1: metaV1[i][m], metaV2: metaV2[i][m], proj: projM[i][m] }; });
      const sumOf = (f) => chans.reduce((s, c, i) => s + f(c, i), 0);
      row.total = { base: sumOf((c) => c.months[m].revenue), meta: sumOf((c, i) => metaM[i][m]), metaV1: sumOf((c, i) => metaV1[i][m]), metaV2: sumOf((c, i) => metaV2[i][m]), proj: sumOf((c, i) => projM[i][m]) };
      monthly.push(row);
    }
    // peso del 4.º trimestre (oct-dic) del total en cada versión, y en la base
    const q4Sum = (f) => { const t = monthly.reduce((a, r) => a + f(r), 0); return t > 0 ? (f(monthly[9]) + f(monthly[10]) + f(monthly[11])) / t : null; };
    shape.q4 = { base: q4Sum((r) => r.total.base), v1: q4Sum((r) => r.total.metaV1), v2: q4Sum((r) => r.total.metaV2) };
    shape.q4Channels = Object.fromEntries(chans.map((c, i) => [c.id, { v1: q4Of(metaV1[i]), v2: q4Of(metaV2[i]) }]));
    // ---- sensibilidad al crecimiento ----
    const gs = [...new Set([0.1, 0.12, 0.16, 0.2, Math.round(g * 1000) / 1000])].sort((a, b) => a - b);
    const sensitivity = gs.map((x) => { const meta = Math.round(baseTotal * (1 + x)); return { growth: x, meta, gap: meta - projTotal, uplift: projTotal > 0 ? meta / projTotal - 1 : null, current: !useCustom && Math.abs(x - g) < 1e-9 }; });
    if (useCustom && baseTotal > 0) {   // con la meta personalizada, su fila exacta es «la que usas»
      sensitivity.push({ growth: customTotal / baseTotal - 1, meta: customTotal, gap: customTotal - projTotal, uplift: projTotal > 0 ? customTotal / projTotal - 1 : null, current: true, custom: true });
      sensitivity.sort((a, b) => a.growth - b.growth);
    }
    // ---- las dos metas lado a lado (la propuesta siempre; la personalizada solo si hay cifra) ----
    const mk = (total) => ({ total, growth: baseTotal > 0 ? total / baseTotal - 1 : null, gap: total - projTotal, uplift: projTotal > 0 ? total / projTotal - 1 : null });
    const metas = { proposed: mk(proposedTotal), custom: customTotal !== null ? mk(customTotal) : null, used: useCustom ? 'custom' : 'proposed' };

    // ---- reparto sugerido (solo sugerencia: la meta se reparte como tú decidas) ----
    let suggestedShares = null;
    if (cal && ser) { suggestedShares = PC.suggestShares(ser, chIds, cal.shareMethod); }
    const calInfo = cal ? { cap: { max: PC.MAX_GROWTH, min: PC.MIN_GROWTH }, params: cal, applied: !PC.isDefault(cal, chIds), shapeUsed } : null;

    return { baseYear, targetYear, growth: g, today, hasData: true, sharesCustom, suggestedShares, calibration: calInfo,
      base: { total: baseTotal, channels: chans },
      meta: { total: metaTotal, growth: baseTotal > 0 ? metaTotal / baseTotal - 1 : null, kind: useCustom ? 'custom' : 'proposed' }, metas,
      projection: { total: projTotal, growth: baseTotal > 0 ? projTotal / baseTotal - 1 : null },
      gap: { total: metaTotal - projTotal, uplift: upTotal },
      rows, monthly, shape, sensitivity, forecastClose, notes, warnings, channels: chans };
  }

  /** Export de la proyección (JSON) con sus supuestos y notas. */
  function toExport(res, { app = 'RevNavigator', version = '' } = {}) {
    if (!res || !res.hasData) return { app, version, empty: true };
    return { app, version, kind: 'projection', baseYear: res.baseYear, targetYear: res.targetYear, assumptions: { growthOnTotalTarget: res.growth, metaUsed: res.meta.kind || 'proposed', metaProposed: res.metas ? res.metas.proposed.total : null, metaCustom: res.metas && res.metas.custom ? res.metas.custom.total : null, minCoverage: MIN_COVERAGE, sharesCustom: res.sharesCustom,
        baseRule: `meses cerrados de ${res.baseYear}; los que faltan, del mismo mes de ${res.baseYear - 1}`, projectionRule: 'ritmo de la ventana de cada canal (meses cerrados) contra los mismos meses del año anterior', calibration: res.calibration ? { applied: res.calibration.applied, windows: res.calibration.params.windows, shareMethod: res.calibration.params.shareMethod, shapeMethod: res.calibration.params.shapeMethod } : null },
      generatedFor: res.today, base: res.base.total, meta: res.meta.total, projection: res.projection.total, gap: res.gap.total,
      byChannel: res.rows.map((r) => ({ channel: r.id, base: r.base, meta: r.meta, metaGrowth: r.metaGrowth, projection: r.proj, projectionGrowth: r.projGrowth, gap: r.gap, last2Months: r.last2, requiredUplift: r.needs })),
      monthly: res.monthly.map((m) => ({ month: m.month, total: m.total, byChannel: m.byChannel })), sensitivity: res.sensitivity, notes: res.notes, warnings: res.warnings };
  }

  function toCsv(res) {
    const q = (s) => (/[",\n]/.test(String(s)) ? `"${String(s).replace(/"/g, '""')}"` : String(s));
    const out = ['tipo,canal,mes,valor'];
    res.monthly.forEach((m) => {
      Object.entries(m.byChannel).forEach(([ch, v]) => { out.push(`base,${ch},${res.baseYear}-${String(m.month).padStart(2, '0')},${v.base}`); out.push(`meta,${ch},${res.targetYear}-${String(m.month).padStart(2, '0')},${v.meta}`); out.push(`proyeccion,${ch},${res.targetYear}-${String(m.month).padStart(2, '0')},${v.proj}`); });
    });
    return out.join('\n') + '\n';
  }

  FP.projection = { build, collect, series, toExport, toCsv, parseAmount, shapeV2, MIN_COVERAGE, MONTHS };
})(typeof window !== 'undefined' ? window : globalThis);
