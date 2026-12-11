/**
 * seasonality.js — Motor de estacionalidad (Fase 2).
 *
 * Entrada: registros canónicos del HISTÓRICO (Fase 1) de un canal.
 * Salida: un perfil con factores por componente, muestras y confianza.
 * No distribuye metas: eso lo hace forecast/planningEngine.js.
 *
 * Modelo multiplicativo (por canal, sobre venta observada):
 *
 *   venta(día) ≈ base(año, mes) × F_diaSemana × F_calendario × F_evento × F_temporada
 *
 * - base(año, mes): promedio de los días "regulares" del mismo mes y año
 *   (sin evento ni festivo). Quita tendencia y efecto mensual.
 * - F_diaSemana: ratio día / base, agrupado por lunes…domingo, centro robusto, promedio 1.
 * - F_calendario (día del mes): ratio / F_diaSemana, agrupado por día 1…31. Solo se aplica
 *   si el efecto supera `calendarEvidenceZ` errores estándar; además se encoge por muestra.
 *   Así no se asume un efecto de quincena: aparece solo si los datos lo muestran.
 * - F_evento / F_festivo: ratio de los días con ese evento contra base × F_diaSemana.
 *   Encogido por muestra, acotado a `eventFactorBounds`, con confianza por años observados.
 * - F_temporada: ratio de días con temporada contra los días regulares del mismo mes que son de
 *   otra temporada (o de ninguna). Las temporadas largas (28 días o más seguidos, como frío o calor)
 *   y las que ocupan el mes completo no se aplican por día: su efecto ya está en el peso mensual y
 *   el factor queda en 1 (se informa).
 * - Peso mensual: índice de venta diaria promedio por mes en años COMPLETOS
 *   (cada mes con ≥ monthMinCoverage de días). Se multiplica por los días del mes del año
 *   planeado al distribuir, así febrero bisiesto recibe su día extra.
 *
 * Métricas (CR, AOV) por mes: razón de sumas (Σpedidos/Σvolumen, Σventa/Σpedidos), nunca promedio de ratios.
 */
(function (root) {
  'use strict';
  const FP = (root.FP = root.FP || {});
  const C = () => FP.config;
  const W = () => FP.weights;
  const Cal = () => FP.calendar;

  const MIN_REGULAR_DAYS_FOR_BASE = 5;
  /** Una temporada que dura al menos tantos días seguidos (frío, calor, cuesta de enero…) ya está en el peso mensual: no se aplica otra vez por día. */
  const SEASON_LONG_RUN_DAYS = 28;
  /** Dos días de una misma temporada separados por más de estos días (p. ej. por un evento de 9 días) cuentan como tramos distintos. */
  const SEASON_GAP_DAYS = 10;
  /**
   * Llave de un evento, festivo o temporada: nombre sin acentos ni mayúsculas y SIN el año.
   * «Hot Sale 2025» y «Hot Sale» son el mismo evento: la fecha puede cambiar de un año a otro, el nombre es lo que lo identifica.
   */
  const keyOf = (s) => {
    const k = FP.normalize.simplify(s);
    const sinAnio = k.replace(/\b(19|20)\d{2}\b/g, ' ').replace(/\s+/g, ' ').trim();
    return sinAnio || k;
  };

  /**
   * Registros con los que se calcula la estacionalidad: el Histórico MÁS la Venta real cargada (días ya cerrados).
   * Si un mismo día y canal está en los dos, gana la Venta real. El corte por año planeado lo hace dailySeries (periodo).
   */
  function sourceRecords(store, cfg) {
    const hist = FP.dataStore.records(store, 'historical');
    if (cfg && cfg.includeActualHistory === false) return hist;
    const act = FP.dataStore.records(store, 'actual');
    if (!act.length) return hist;
    const observed = (r) => r.date && r.channel && r.metrics && r.metrics.revenue && r.metrics.revenue.source === 'observed';
    const have = new Set();
    act.forEach((r) => { if (observed(r)) have.add(`${r.date}|${r.channel}`); });
    return hist.filter((r) => !have.has(`${r.date}|${r.channel}`)).concat(act);
  }

  /* ---------- Serie diaria ---------- */

  /**
   * Registros históricos de un canal, deduplicados por llave (última carga gana),
   * dentro del periodo, con venta observada ≥ 0.
   */
  function dailySeries(records, channel, period = {}) {
    const byKey = new Map();
    records.forEach((r) => {
      if (r.channel !== channel || !r.date) return;
      if (period.from && r.date < period.from) return;
      if (period.to && r.date > period.to) return;
      byKey.set(r.key, r);
    });
    return [...byKey.values()]
      .filter((r) => r.metrics.revenue.source === 'observed' && r.metrics.revenue.value >= 0)
      .map((r) => {
        const a = Cal().getDateAttributes(r.date);
        const holiday = r.holiday || (r.dayType === 'holiday' ? 'Festivo' : null);
        return {
          date: r.date, year: a.year, month: a.month, dow: a.dayOfWeekIndex,
          dom: +r.date.slice(8, 10), value: r.metrics.revenue.value,
          orders: r.metrics.orders.source === 'observed' ? r.metrics.orders.value : null,
          traffic: r.metrics.trafficVolume.source === 'observed' ? r.metrics.trafficVolume.value : null,
          event: r.event || null, holiday, season: r.season || null,
          src: String(r.key || '').endsWith('|actual') ? 'actual' : 'historical',
          regular: !r.event && !holiday && (r.dayType === 'regular' || !r.dayType)
        };
      })
      .sort((a, b) => (a.date < b.date ? -1 : 1));
  }

  const ymKey = (d) => `${d.year}-${d.month}`;

  /** Base por año-mes: promedio de días regulares (o de todos si hay pocos regulares). */
  function monthBaselines(series) {
    const groups = new Map();
    series.forEach((d) => {
      const k = ymKey(d);
      if (!groups.has(k)) groups.set(k, { reg: [], all: [] });
      groups.get(k).all.push(d.value);
      if (d.regular) groups.get(k).reg.push(d.value);
    });
    const out = new Map();
    groups.forEach((g, k) => out.set(k, W().mean(g.reg.length >= MIN_REGULAR_DAYS_FOR_BASE ? g.reg : g.all)));
    return out;
  }

  /* ---------- Componentes ---------- */

  /** Junta el índice de un mes de varios años. robust = lo de siempre; mean = promedio simple; recent = el año más reciente pesa la mitad. */
  function combineYears(arr, method, cfg) {
    if (method === 'mean') return W().mean(arr);
    if (method === 'recent' && arr.length >= 2) return 0.5 * arr[arr.length - 1] + 0.5 * W().mean(arr.slice(0, -1));
    return arr.length >= 3 ? W().robustCenter(arr, cfg.smoothing) : W().mean(arr);
  }

  function calculateMonthlyWeights(series, cfg) {
    const byYear = new Map();
    series.forEach((d) => {
      if (!byYear.has(d.year)) byYear.set(d.year, Array.from({ length: 12 }, () => ({ sum: 0, n: 0 })));
      const m = byYear.get(d.year)[d.month - 1];
      m.sum += d.value; m.n += 1;
    });
    const complete = [];
    const partial = [];
    byYear.forEach((months, y) => {
      const ok = months.every((m, i) => m.n / Cal().daysInMonth(y, i + 1) >= cfg.monthMinCoverage);
      (ok ? complete : partial).push(y);
    });
    complete.sort();
    const perYear = complete.map((y) => {
      const months = byYear.get(y);
      const avg = months.map((m) => m.sum / m.n);
      const avgMean = W().mean(avg);
      const est = avg.map((a, i) => a * Cal().daysInMonth(y, i + 1));
      const tot = est.reduce((a, b) => a + b, 0);
      return { year: y, index: avg.map((a) => (avgMean ? a / avgMean : null)), share: est.map((e) => (tot ? e / tot : null)) };
    });
    const combine = (arr) => combineYears(arr, cfg.monthlyMethod, cfg);
    const confidence = W().confidenceFrom(complete.length, cfg.yearThresholds);
    const index = Array.from({ length: 12 }, (_, i) => (perYear.length ? combine(perYear.map((p) => p.index[i])) : null));
    const histShare = Array.from({ length: 12 }, (_, i) => (perYear.length ? W().mean(perYear.map((p) => p.share[i])) : null));
    return {
      available: perYear.length > 0,
      confidence,
      yearsUsed: complete,
      partialYears: partial.sort(),
      index: perYear.length ? W().normalizeToMeanOne(index) : Array(12).fill(1),
      histShare,
      perYear,
      note: perYear.length ? null : 'No hay ningún año completo en el periodo: el peso mensual usa días del mes (uniforme).'
    };
  }

  function calculateDayOfWeekWeights(series, baselines, cfg) {
    const groups = Array.from({ length: 7 }, () => []);
    series.forEach((d) => {
      const b = baselines.get(ymKey(d));
      if (d.regular && b > 0) groups[d.dow - 1].push(d.value / b);
    });
    const samples = groups.map((g) => g.length);
    const outliers = groups.reduce((a, g) => a + W().countOutliers(g, cfg.outlierMadK), 0);
    const raw = groups.map((g) => (g.length >= cfg.minSamples ? W().robustCenter(g, cfg.dowSmoothing || cfg.smoothing) : null));
    const available = raw.every((f) => f !== null);
    const confidence = available ? W().confidenceFrom(Math.min(...samples), cfg.sampleThresholds.dayOfWeek) : 'insufficient';
    const factors = available ? W().normalizeToMeanOne(raw) : Array(7).fill(1);
    return { available, confidence, factors, raw, samples, outliers };
  }

  /** Factores por día del mes a partir de las razones por día (z = evidencia mínima en errores estándar, k = encogimiento). */
  function domFactorsFromGroups(groups, cfg, z, k) {
    const samples = groups.map((g) => g.length);
    const raw = groups.map((g) => (g.length >= cfg.minSamples ? W().robustCenter(g, cfg.smoothing) : null));
    const se = groups.map((g) => W().robustStdError(g));
    const significant = raw.map((f, i) => f !== null && se[i] !== null &&
      Math.abs(f - 1) >= cfg.calendarMinEffect && Math.abs(f - 1) > z * se[i]);
    let factors = raw.map((f, i) => (significant[i] ? W().shrink(f, samples[i], k) : 1));
    // Renormalizar para que el promedio de días 1–28 (presentes en todo mes) sea 1
    const m = W().mean(factors.slice(0, 28));
    if (m) factors = factors.map((f) => f / m);
    const available = raw.slice(0, 28).every((f) => f !== null);
    return { samples, raw, se, significant, factors, available };
  }

  function calculateDayOfMonthWeights(series, baselines, dowFactors, cfg) {
    const groups = Array.from({ length: 31 }, () => []);
    series.forEach((d) => {
      const b = baselines.get(ymKey(d));
      if (d.regular && b > 0) groups[d.dom - 1].push(d.value / (b * dowFactors[d.dow - 1]));
    });
    const k = cfg.calendarShrinkageK != null ? cfg.calendarShrinkageK : cfg.shrinkageK;
    const { samples, raw, se, significant, factors, available } = domFactorsFromGroups(groups, cfg, cfg.calendarEvidenceZ, k);
    const minN = Math.min(...samples.slice(0, 28));
    const segment = (days) => W().mean(days.map((d) => factors[d - 1]));
    return {
      available, confidence: available ? W().confidenceFrom(minN, cfg.sampleThresholds.calendar) : 'insufficient',
      factors: available ? factors : Array(31).fill(1), raw, samples, significant, stdError: se,
      significantDays: significant.filter(Boolean).length,
      segments: { inicio: segment([1, 2, 3]), quincena: segment([14, 15, 16]), fin: segment([28, 29, 30, 31].filter((d) => raw[d - 1] !== null)) }
    };
  }

  /** Encogimiento (k) y mínimo de días de cada tipo. Festivos tienen valores propios; eventos y temporadas pueden tenerlos (los fija la selección automática). */
  function paramsFor(type, cfg) {
    const pick = (specific, general) => (cfg[specific] != null ? cfg[specific] : cfg[general]);
    if (type === 'holiday') return { k: pick('holidayShrinkageK', 'shrinkageK'), min: pick('holidayMinSamples', 'minSamples') };
    if (type === 'event') return { k: pick('eventShrinkageK', 'shrinkageK'), min: pick('eventMinSamples', 'minSamples') };
    if (type === 'season') return { k: pick('seasonShrinkageK', 'shrinkageK'), min: pick('seasonMinSamples', 'minSamples') };
    return { k: cfg.shrinkageK, min: cfg.minSamples };
  }

  /** Factores por grupo (eventos, festivos o temporadas). */
  function groupFactors(entries, cfg, type) {
    const groups = new Map();
    entries.forEach((e) => {
      if (!groups.has(e.key)) groups.set(e.key, { key: e.key, name: e.name, type, ratios: [], years: new Set() });
      const g = groups.get(e.key);
      g.ratios.push(e.ratio); g.years.add(e.year);
    });
    const out = {};
    /* Festivos: un día suelto ya es un dato válido y suelen ser pocos, por eso tienen su propio mínimo y encogimiento
       (back-test año por año: k = 1 reduce el error de festivos de 0.45 a 0.26; eventos y temporadas siguen con k = 6). */
    const { k: shrinkK, min: minSamples } = paramsFor(type, cfg);
    groups.forEach((g) => {
      const n = g.ratios.length;
      const raw = W().robustCenter(g.ratios, cfg.smoothing);
      const occurrences = g.years.size;
      let confidence = W().confidenceFrom(occurrences, cfg.eventYearThresholds);
      if (n < minSamples) confidence = 'insufficient';
      const shrunk = W().clamp(W().shrink(raw, n, shrinkK), cfg.eventFactorBounds);
      const capped = raw !== W().clamp(raw, cfg.eventFactorBounds);
      out[g.key] = {
        key: g.key, name: g.name, type, raw, factor: confidence === 'insufficient' ? 1 : shrunk,
        applied: confidence !== 'insufficient', samples: n, occurrences, years: [...g.years].sort(), confidence,
        outliers: W().countOutliers(g.ratios, cfg.outlierMadK), capped,
        note: confidence === 'insufficient'
          ? (type === 'holiday' && g.key !== 'holiday:*' ? `Menos de ${minSamples} días observados: se usa el factor de Festivo (general).` : `Menos de ${minSamples} días observados: no se aplica.`) :
          confidence === 'limited' ? 'Observado en un solo año: factor encogido hacia 1.' : null
      };
    });
    return out;
  }

  /** Un dato por día de evento o festivo: razón entre la venta y lo esperado (promedio regular del mes × día de la semana). */
  function collectEventEntries(series, baselines, dowFactors) {
    const ev = [], hol = [];
    series.forEach((d) => {
      const b = baselines.get(ymKey(d));
      if (!(b > 0)) return;
      const ratio = d.value / (b * dowFactors[d.dow - 1]);
      if (d.event) ev.push({ key: `event:${keyOf(d.event)}`, name: d.event, year: d.year, ratio });
      else if (d.holiday) {
        hol.push({ key: `holiday:${keyOf(d.holiday)}`, name: d.holiday, year: d.year, ratio });
        hol.push({ key: 'holiday:*', name: 'Festivo (general)', year: d.year, ratio });
      }
    });
    return { ev, hol };
  }

  function calculateEventWeights(series, baselines, dowFactors, cfg, pre) {
    const { ev, hol } = pre || collectEventEntries(series, baselines, dowFactors);
    return { ...groupFactors(ev, cfg, 'event'), ...groupFactors(hol, cfg, 'holiday') };
  }

  /** Llaves de temporadas que en algún año duran SEASON_LONG_RUN_DAYS o más días seguidos (los eventos y festivos dentro no cortan el tramo). */
  function longSeasonKeys(series) {
    const byKey = new Map();
    series.forEach((d) => {
      if (!d.season) return;
      const k = `${keyOf(d.season)}|${d.year}`;
      if (!byKey.has(k)) byKey.set(k, new Set());
      byKey.get(k).add(d.date);
    });
    const day = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000;
    const long = new Set();
    byKey.forEach((dates, k) => {
      const ds = [...dates].map(day).sort((a, b) => a - b);
      let start = ds[0], prev = ds[0];
      const close = (end) => { if (end - start + 1 >= SEASON_LONG_RUN_DAYS) long.add(k.split('|')[0]); };
      for (let i = 1; i < ds.length; i++) {
        if (ds[i] - prev > SEASON_GAP_DAYS) { close(prev); start = ds[i]; }
        prev = ds[i];
      }
      close(prev);
    });
    return long;
  }

  function collectSeasonEntries(series, dowFactors) {
    const longKeys = longSeasonKeys(series);
    // Base: días regulares del mismo año-mes que NO son de esa temporada (sin temporada o de otra temporada).
    // Antes solo se tomaban días sin ninguna temporada y, si el calendario etiqueta todos los días, nunca había base.
    const byMonth = new Map();
    series.forEach((d) => {
      if (!d.regular) return;
      const k = ymKey(d);
      if (!byMonth.has(k)) byMonth.set(k, { sum: 0, n: 0, bySeason: new Map() });
      const g = byMonth.get(k);
      const v = d.value / dowFactors[d.dow - 1];
      g.sum += v; g.n += 1;
      const sk = d.season ? keyOf(d.season) : '';
      const t = g.bySeason.get(sk) || { sum: 0, n: 0 };
      t.sum += v; t.n += 1; g.bySeason.set(sk, t);
    });
    const entries = [];
    const absorbed = new Map();
    series.forEach((d) => {
      if (!d.season || !d.regular) return;
      const k = keyOf(d.season);
      if (longKeys.has(k)) { absorbed.set(k, (absorbed.get(k) || 0) + 1); return; }
      const g = byMonth.get(ymKey(d));
      const own = (g && g.bySeason.get(k)) || { sum: 0, n: 0 };
      const nBase = g ? g.n - own.n : 0;
      if (!g || nBase < MIN_REGULAR_DAYS_FOR_BASE) { absorbed.set(k, (absorbed.get(k) || 0) + 1); return; }
      const base = (g.sum - own.sum) / nBase;
      entries.push({ key: `season:${k}`, name: d.season, year: d.year, ratio: (d.value / dowFactors[d.dow - 1]) / base });
    });
    return { entries, absorbed, longKeys };
  }

  function calculateSeasonWeights(series, dowFactors, cfg, pre) {
    const { entries, absorbed, longKeys } = pre || collectSeasonEntries(series, dowFactors);
    const out = groupFactors(entries, cfg, 'season');
    absorbed.forEach((n, k) => {
      const key = `season:${k}`;
      if (!out[key]) {
        const name = series.find((d) => d.season && keyOf(d.season) === k).season;
        out[key] = { key, name, type: 'season', raw: null, factor: 1, applied: false, samples: n, occurrences: 0, years: [],
          confidence: 'insufficient', outliers: 0, capped: false,
          note: longKeys.has(k) ? `Dura ${SEASON_LONG_RUN_DAYS} días o más seguidos: su efecto ya está en el peso mensual.`
            : 'No hay otros días del mismo mes con qué compararla. Su efecto ya está en el peso mensual.' };
      }
    });
    return out;
  }


  /* ───────── Selección automática de encogimiento (k) y mínimo de días ─────────
     Para cada tipo (festivos, eventos, temporadas) y canal se predice cada año dejándolo fuera ("un año fuera") con el
     historial de los demás años, y se mide cuánto se equivoca cada combinación. Solo se cambia lo actual si la mejora es clara
     y hay datos suficientes; si no, se conserva lo actual. */
  const NO_ADJUST_K = 1e9;               // k enorme = el factor queda en 1 (no ajustar)
  const TUNE_K = [0.5, 1, 2, 6, NO_ADJUST_K];
  const TUNE_MIN = [1, 2, 3];
  const TUNE_LABEL = { holiday: 'Festivos', event: 'Eventos', season: 'Temporadas' };

  function tuneOne(entries, type, cfg) {
    const def = paramsFor(type, cfg);
    const specific = entries.filter((e) => e.key !== 'holiday:*');
    const general = entries.filter((e) => e.key === 'holiday:*');
    const years = [...new Set(specific.map((e) => e.year))].sort();
    const kTxt = (k, m) => `k = ${k >= NO_ADJUST_K ? 'sin ajuste' : k} · mínimo ${m} días`;
    const base = { type, label: TUNE_LABEL[type], valueText: kTxt(def.k, def.min), k: def.k, minSamples: def.min, defaultK: def.k, defaultMin: def.min, changed: false, years, nObs: 0, table: [], maeDefault: null, maeNeutral: null, maeChosen: null };
    if (years.length < 2) return { ...base, reason: 'Solo hay un año con este tipo de días: no se puede probar. Se usa lo configurado.' };
    const bounds = cfg.eventFactorBounds;
    const byKey = new Map();
    specific.forEach((e) => { if (!byKey.has(e.key)) byKey.set(e.key, []); byKey.get(e.key).push(e); });
    const center = (arr) => W().robustCenter(arr.map((e) => e.ratio), cfg.smoothing);
    const predict = (others, genOthers, k, min) => {
      if (others.length >= min && others.length) return W().clamp(W().shrink(center(others), others.length, k), bounds);
      if (type === 'holiday' && genOthers.length >= min && genOthers.length) return W().clamp(W().shrink(center(genOthers), genOthers.length, k), bounds);
      return 1;
    };
    const grid = [];
    TUNE_K.forEach((k) => TUNE_MIN.forEach((m) => grid.push({ k, min: m, err: 0, yr: {} })));
    if (!grid.some((c) => c.k === def.k && c.min === def.min)) grid.push({ k: def.k, min: def.min, err: 0, yr: {} });
    const yearsWithObs = new Set();
    let neutral = 0, n = 0;
    years.forEach((y) => {
      const genOthers = general.filter((e) => e.year !== y);
      byKey.forEach((arr) => {
        const obs = arr.filter((e) => e.year === y);
        if (!obs.length) return;
        const others = arr.filter((e) => e.year !== y);
        obs.forEach((o) => { neutral += Math.abs(o.ratio - 1); n += 1; });
        yearsWithObs.add(y);
        grid.forEach((c) => {
          const pr = predict(others, genOthers, c.k, c.min);
          obs.forEach((o) => { const e = Math.abs(o.ratio - pr); c.err += e; c.yr[y] = (c.yr[y] || 0) + e; });
        });
      });
    });
    if (!n) return { ...base, reason: 'No hay días comparables entre años.' };
    grid.forEach((c) => { c.mae = c.err / n; });
    const d0 = grid.find((c) => c.k === def.k && c.min === def.min);
    let best = grid[0]; grid.forEach((c) => { if (c.mae < best.mae - 1e-12) best = c; });
    const table = grid.map((c) => ({ k: c.k, min: c.min, mae: c.mae })).sort((a, b) => a.mae - b.mae);
    const minObs = cfg.tuneMinObs != null ? cfg.tuneMinObs : 12, margin = cfg.tuneMargin != null ? cfg.tuneMargin : 0.1;
    const out = { ...base, nObs: n, table, maeDefault: d0.mae, maeNeutral: neutral / n, maeChosen: d0.mae };
    if (n < minObs) return { ...out, reason: `Solo ${n} días para probar (mínimo ${minObs}). Se usa lo configurado.` };
    /* Para cambiar lo configurado: mejora relativa clara Y que gane en la mayoría de los años probados (evita decidir por un solo año). */
    const ys = [...yearsWithObs];
    const sorted = grid.slice().sort((a, b) => a.mae - b.mae);
    const pick = sorted.find((c) => c !== d0 && d0.mae - c.mae >= Math.max(0.02, margin * d0.mae)
      && ys.filter((y) => (c.yr[y] || 0) <= (d0.yr[y] || 0) + 1e-12).length * 2 > ys.length);
    if (pick) {
      return { ...out, k: pick.k, minSamples: pick.min, valueText: kTxt(pick.k, pick.min), changed: true, maeChosen: pick.mae, yearsTested: ys.length,
        reason: `Error ${pick.mae.toFixed(2)} con k = ${pick.k >= NO_ADJUST_K ? 'sin ajuste' : pick.k} y mínimo ${pick.min}, contra ${d0.mae.toFixed(2)} con lo configurado; gana en la mayoría de los años.` };
    }
    return { ...out, reason: best.mae < d0.mae ? 'Hay una mejora pequeña o poco consistente entre años; no se cambia lo configurado.' : 'Lo configurado ya está entre lo mejor; no se cambia.' };
  }

  /** Devuelve la configuración con los valores elegidos y el detalle de la prueba. */
  function autoTune(entriesByType, cfg) {
    const tuned = { ...cfg }, detail = {};
    Object.entries(entriesByType).forEach(([type, entries]) => {
      const r = tuneOne(entries, type, cfg);
      detail[type] = r;
      if (r.changed) { tuned[`${type}ShrinkageK`] = r.k; tuned[`${type}MinSamples`] = r.minSamples; }
    });
    return { cfg: tuned, detail };
  }


  /* ───────── Fase 2: día de la semana, día del mes y peso mensual ───────── */
  const SMOOTH_LABEL = { winsorized_mean: 'Media winsorizada', trimmed_mean: 'Media recortada', median: 'Mediana', none: 'Sin suavizado' };
  const MONTHLY_LABEL = { robust: 'Promedio robusto de los años', mean: 'Promedio simple', recent: 'Año más reciente pesa la mitad' };

  /** Corre los años "uno fuera" para una lista de candidatos y devuelve el detalle y la decisión. */
  function runFoldTune({ type, label, years, grid, def, foldFn, cfg, minObs, valueText, apply, floorAbs = 0.005, extra = {} }) {
    const base = { type, label, changed: false, years, nObs: 0, table: [], maeDefault: null, maeNeutral: null, maeChosen: null, valueText: valueText(def), apply: null, ...extra };
    let n = 0, neutral = 0; const ys = [];
    years.forEach((y) => {
      const f = foldFn(y);
      if (!f || !f.obs.length) return;
      ys.push(y);
      f.obs.forEach((o) => { neutral += Math.abs(o.ratio - 1); n += 1; });
      grid.forEach((c) => {
        const pr = f.predictor(c);
        f.obs.forEach((o) => { const e = Math.abs(o.ratio - pr(o)); c.err = (c.err || 0) + e; c.yr = c.yr || {}; c.yr[y] = (c.yr[y] || 0) + e; });
      });
    });
    if (ys.length < 2 || !n) return { ...base, reason: 'Se necesitan al menos 2 años con datos para probar. Se usa lo configurado.' };
    grid.forEach((c) => { c.mae = c.err / n; });
    const d0 = grid.find(def.match);
    const table = grid.map((c) => ({ text: valueText(c), mae: c.mae })).sort((a, b) => a.mae - b.mae);
    const out = { ...base, nObs: n, table, maeDefault: d0.mae, maeNeutral: neutral / n, maeChosen: d0.mae, yearsTested: ys.length };
    if (n < minObs) return { ...out, reason: `Solo ${n} datos para probar (mínimo ${minObs}). Se usa lo configurado.` };
    const margin = cfg.tuneMargin != null ? cfg.tuneMargin : 0.1;
    const pick = grid.slice().sort((a, b) => a.mae - b.mae).find((c) => c !== d0 && d0.mae - c.mae >= Math.max(floorAbs, margin * d0.mae)
      && ys.filter((y) => (c.yr[y] || 0) <= (d0.yr[y] || 0) + 1e-12).length * 2 > ys.length);
    if (!pick) return { ...out, reason: 'Lo configurado ya es de lo mejor o la mejora es pequeña o inconsistente entre años; no se cambia.' };
    return { ...out, changed: true, valueText: valueText(pick), maeChosen: pick.mae, apply: pick,
      reason: `Error ${pick.mae.toFixed(3)} contra ${d0.mae.toFixed(3)} con lo configurado; gana en la mayoría de los años.` };
  }

  function tuneDow(series, baselines, cfg) {
    const years = [...new Set(series.map((d) => d.year))].sort();
    const cur = cfg.dowSmoothing || cfg.smoothing;
    const grid = Object.keys(SMOOTH_LABEL).map((sm) => ({ sm }));
    const reg = series.filter((d) => d.regular && baselines.get(ymKey(d)) > 0).map((d) => ({ year: d.year, dow: d.dow, ratio: d.value / baselines.get(ymKey(d)) }));
    return runFoldTune({
      type: 'dow', label: 'Día de la semana', years, grid, def: { sm: cur, match: (c) => c.sm === cur }, cfg, minObs: 200,
      valueText: (c) => SMOOTH_LABEL[c.sm],
      foldFn: (y) => {
        const groups = Array.from({ length: 7 }, () => []);
        reg.forEach((o) => { if (o.year !== y) groups[o.dow - 1].push(o.ratio); });
        if (groups.some((g) => g.length < cfg.minSamples)) return null;
        return { obs: reg.filter((o) => o.year === y), predictor: (c) => {
          const f = W().normalizeToMeanOne(groups.map((g) => W().robustCenter(g, c.sm)));
          return (o) => f[o.dow - 1];
        } };
      }
    });
  }

  function tuneDom(series, baselines, dowFactors, cfg) {
    const years = [...new Set(series.map((d) => d.year))].sort();
    const curK = cfg.calendarShrinkageK != null ? cfg.calendarShrinkageK : cfg.shrinkageK, curZ = cfg.calendarEvidenceZ;
    const grid = [];
    [1, 2, 3, NO_ADJUST_K].forEach((z) => [1, 6].forEach((k) => grid.push({ z, k })));
    if (!grid.some((c) => c.z === curZ && c.k === curK)) grid.push({ z: curZ, k: curK });
    const reg = series.filter((d) => d.regular && baselines.get(ymKey(d)) > 0)
      .map((d) => ({ year: d.year, dom: d.dom, ratio: d.value / (baselines.get(ymKey(d)) * dowFactors[d.dow - 1]) }));
    return runFoldTune({
      type: 'dom', label: 'Día del mes', years, grid, def: { z: curZ, k: curK, match: (c) => c.z === curZ && c.k === curK }, cfg, minObs: 300,
      valueText: (c) => (c.z >= NO_ADJUST_K ? 'Sin factor por día del mes' : `Evidencia z = ${c.z} · k = ${c.k}`),
      foldFn: (y) => {
        const groups = Array.from({ length: 31 }, () => []);
        reg.forEach((o) => { if (o.year !== y) groups[o.dom - 1].push(o.ratio); });
        return { obs: reg.filter((o) => o.year === y), predictor: (c) => {
          const r = domFactorsFromGroups(groups, cfg, c.z, c.k);
          return (o) => (r.available ? r.factors[o.dom - 1] : 1);
        } };
      }
    });
  }

  function tuneMonthly(monthly, cfg) {
    const per = monthly.perYear || [];
    const cur = cfg.monthlyMethod || 'robust';
    const base = { type: 'monthly', label: 'Peso mensual', changed: false, years: per.map((p) => p.year), nObs: 0, table: [], maeDefault: null, maeNeutral: null, maeChosen: null, valueText: MONTHLY_LABEL[cur], apply: null };
    if (per.length < 3) return { ...base, reason: `Se probará cuando haya 3 años completos (hoy hay ${per.length}). Se usa lo configurado.` };
    const grid = Object.keys(MONTHLY_LABEL).map((m) => ({ m }));
    return runFoldTune({
      type: 'monthly', label: 'Peso mensual', years: per.map((p) => p.year), grid, def: { m: cur, match: (c) => c.m === cur }, cfg, minObs: 24, floorAbs: 0.003,
      valueText: (c) => MONTHLY_LABEL[c.m],
      foldFn: (y) => {
        const others = per.filter((p) => p.year !== y), tgt = per.find((p) => p.year === y);
        if (others.length < 2) return null;
        return { obs: tgt.index.map((v, i) => ({ ratio: v, i })), predictor: (c) => {
          const f = W().normalizeToMeanOne(Array.from({ length: 12 }, (_, i) => combineYears(others.map((p) => p.index[i]), c.m, cfg)));
          return (o) => f[o.i];
        } };
      }
    });
  }

  function calculateMetricAssumptions(series, cfg) {
    const acc = Array.from({ length: 12 }, () => ({ rev: 0, ordA: 0, ordC: 0, trf: 0, nA: 0, nC: 0 }));
    const all = { rev: 0, ordA: 0, ordC: 0, trf: 0, nA: 0, nC: 0 };
    series.forEach((d) => {
      [acc[d.month - 1], all].forEach((a) => {
        if (d.orders !== null) { a.rev += d.value; a.ordA += d.orders; a.nA++; }
        if (d.orders !== null && d.traffic !== null) { a.ordC += d.orders; a.trf += d.traffic; a.nC++; }
      });
    });
    const pack = (a) => ({
      aov: a.nA >= cfg.minSamples ? FP.metrics.calculateAOV(a.rev, a.ordA) : null,
      conversionRate: a.nC >= cfg.minSamples ? FP.metrics.calculateConversionRate(a.ordC, a.trf) : null,
      samplesAov: a.nA, samplesCr: a.nC
    });
    return { byMonth: acc.map(pack), overall: pack(all) };
  }

  /* ---------- Orquestación ---------- */

  /** Periodo efectivo según configuración y año planeado. */
  function resolvePeriod(cfg, targetYear) {
    const hp = cfg.historicalPeriod || {};
    if (hp.mode === 'custom') return { from: hp.from || null, to: hp.to || null, mode: 'custom' };
    if (hp.mode === 'all') return { from: null, to: null, mode: 'all' };
    return { from: null, to: `${targetYear - 1}-12-31`, mode: 'before_target' };
  }

  /**
   * Perfil de estacionalidad de un canal.
   * @param {Array} records   registros canónicos históricos (todas las colecciones de tipo historical)
   * @param {string} channel
   * @param {object} cfg      config de planeación efectiva (defaults + ajustes del usuario)
   * @param {number} targetYear
   */
  function buildChannelProfile(records, channel, cfg, targetYear) {
    const period = resolvePeriod(cfg, targetYear);
    const series = dailySeries(records, channel, period);
    const baselines = monthBaselines(series);
    const auto = cfg.tuneMode !== 'manual';
    const detail = {};
    let cfgUsed = cfg;
    let monthly = calculateMonthlyWeights(series, cfgUsed);
    if (auto) {
      const tm = tuneMonthly(monthly, cfgUsed); detail.monthly = tm;
      if (tm.changed) { cfgUsed = { ...cfgUsed, monthlyMethod: tm.apply.m }; monthly = calculateMonthlyWeights(series, cfgUsed); }
      const td = tuneDow(series, baselines, cfgUsed); detail.dow = td;
      if (td.changed) cfgUsed = { ...cfgUsed, dowSmoothing: td.apply.sm };
    }
    const dayOfWeek = calculateDayOfWeekWeights(series, baselines, cfgUsed);
    if (auto) {
      const tc = tuneDom(series, baselines, dayOfWeek.factors, cfgUsed); detail.dom = tc;
      if (tc.changed) cfgUsed = { ...cfgUsed, calendarEvidenceZ: tc.apply.z, calendarShrinkageK: tc.apply.k };
    }
    const calendar = calculateDayOfMonthWeights(series, baselines, dayOfWeek.factors, cfgUsed);
    const evEntries = collectEventEntries(series, baselines, dayOfWeek.factors);
    const seasonPre = collectSeasonEntries(series, dayOfWeek.factors);
    let tuning = { mode: 'manual', detail: {} };
    if (auto) {
      const t = autoTune({ holiday: evEntries.hol, event: evEntries.ev, season: seasonPre.entries }, cfgUsed);
      cfgUsed = t.cfg; tuning = { mode: 'auto', detail: { ...t.detail, ...detail } };
    }
    const events = calculateEventWeights(series, baselines, dayOfWeek.factors, cfgUsed, evEntries);
    const seasons = calculateSeasonWeights(series, dayOfWeek.factors, cfgUsed, seasonPre);
    const metrics = calculateMetricAssumptions(series, cfg);
    const years = [...new Set(series.map((d) => d.year))].sort();
    return {
      channel,
      metric: 'revenue',
      period: { ...period, firstDate: series.length ? series[0].date : null, lastDate: series.length ? series[series.length - 1].date : null },
      days: series.length,
      sources: { historical: series.filter((d) => d.src === 'historical').length, actual: series.filter((d) => d.src === 'actual').length },
      years,
      sufficiency: W().confidenceFrom(monthly.yearsUsed.length, cfg.yearThresholds),
      monthly, dayOfWeek, calendar, events, seasons, metrics, tuning,
      outliersDetected: dayOfWeek.outliers + Object.values(events).reduce((a, e) => a + e.outliers, 0)
    };
  }

  function buildProfiles(records, cfg, targetYear) {
    const out = {};
    C().channelIds.forEach((ch) => { out[ch] = buildChannelProfile(records, ch, cfg, targetYear); });
    return out;
  }

  /** Configuración efectiva: defaults de config.planning + ajustes guardados del usuario. */
  function effectiveConfig(settings = {}) {
    const d = C().planning;
    const merged = JSON.parse(JSON.stringify(d));
    Object.entries(settings || {}).forEach(([k, v]) => {
      if (v && typeof v === 'object' && !Array.isArray(v) && merged[k] && typeof merged[k] === 'object') merged[k] = { ...merged[k], ...v };
      else if (v !== undefined) merged[k] = v;
    });
    const u = settings && settings.standardShape;
    if (u) {
      const dd = d.standardShape;
      merged.standardShape = {
        enabled: Boolean(u.enabled),
        dayOfWeek: Array.isArray(u.dayOfWeek) && u.dayOfWeek.length === 7 ? u.dayOfWeek.map((x) => (x > 0 ? x : 1)) : dd.dayOfWeek.slice(),
        events: Array.isArray(u.events) ? u.events.map((e) => ({ ...e })) : []
      };
    }
    if (settings && settings.generalAov) {
      const g = settings.generalAov;
      merged.generalAov = { ...d.generalAov, ...g, lines: Array.isArray(g.lines) ? g.lines.map((l) => ({ ...l })) : [] };
    }
    if (settings && settings.crSource) {
      C().channelIds.forEach((ch) => { merged.crSource[ch] = { ...d.crSource[ch], ...(settings.crSource[ch] || {}) }; });
    }
    if (settings && settings.assumptions) {
      C().channelIds.forEach((ch) => { merged.assumptions[ch] = { ...d.assumptions[ch], ...(settings.assumptions[ch] || {}) }; });
    }
    return merged;
  }

  FP.seasonality = {
    dailySeries, monthBaselines, calculateMonthlyWeights, calculateDayOfWeekWeights, calculateDayOfMonthWeights,
    calculateEventWeights, calculateSeasonWeights, calculateMetricAssumptions,
    autoTune, tuneOne, tuneDow, tuneDom, tuneMonthly, NO_ADJUST_K, paramsFor, sourceRecords, resolvePeriod, buildChannelProfile, buildProfiles, effectiveConfig, keyOf
  };
})(typeof window !== 'undefined' ? window : globalThis);
