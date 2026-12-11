/**
 * planExport.js — Excel «Plan del año siguiente» a partir del resultado de FP.projection.build().
 *
 * Hojas: Resumen · Drivers (sesiones, ticket, CR, pedidos y pacientes: base, proyección, meta, deltas y brecha) · Meta por mes (las dos versiones) · una hoja por canal (venta del año base contra la meta, crecimiento, brecha y drivers) · Supuestos.
 * Las dos versiones de la distribución mensual van siempre juntas: «Como hoy» (la forma de la base) y «Versión 2» (suavizada y con tope al 4.º trimestre).
 * Todo sale de datos que ya tiene la app; no inventa cifras. Los drivers son aritmética sobre el CR y el ticket del año base (no un pronóstico).
 *
 *   buildPlanBook(res, { name?, generatedAt?, drivers? }) → { sheets } para FP.xlsxWriter.build
 *   fileName(res) → 'plan_2027_AAAA-MM-DD.xlsx'
 */
(function (root) {
  'use strict';
  const FP = (root.FP = root.FP || {});
  const fin = (v) => typeof v === 'number' && Number.isFinite(v);
  const SRC = { real: 'Real', prior_year: 'Año anterior', missing: 'Sin dato' };
  const KIND = { proposed: 'propuesta (base × crecimiento)', custom: 'personalizada (cifra que te piden)' };
  const pctTxt = (v) => (fin(v) ? `${(v * 100).toFixed(1).replace(/\.0$/, '')} %` : '—');

  const money = (v) => ({ v: fin(v) ? v : null, f: 'money' });
  const pct = (v) => ({ v: fin(v) ? v : null, f: 'pct' });
  const int = (v) => ({ v: fin(v) ? Math.round(v) : null, f: 'int' });
  const dec = (v) => ({ v: fin(v) ? v : null, f: 'dec' });
  const head = (arr) => arr.map((v) => ({ v, f: 'head' }));
  const title = (v) => [{ v, f: 'title' }];
  const note = (v) => [{ v, f: 'note' }];
  const yoy = (meta, base) => (fin(meta) && fin(base) && base > 0 ? meta / base - 1 : null);
  const sum = (a) => a.reduce((s, x) => s + (fin(x) ? x : 0), 0);

  function chLabel(res, id) { const c = res.channels.find((x) => x.id === id); return c ? c.label : id; }
  const safe = (n) => String(n).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31).trim();

  /**
   * Drivers de un canal para una meta mensual. `month` puede ser el mes del año base ({ revenue, orders, traffic })
   * o solo sus sesiones (número). Con el mes completo se usan el ticket y el CR de ESE mes (así un mes con meta menor
   * que su venta nunca pide más pedidos que los que tuvo); si al mes le falta dato, se usan los del año base completo.
   */
  function drivers(c, metaMonth, month) {
    const m = month && typeof month === 'object' ? month : { traffic: month };
    const trafficMonth = m.traffic;
    const mAov = fin(m.revenue) && fin(m.orders) && m.orders > 0 ? m.revenue / m.orders : null;
    const mCr = fin(m.orders) && fin(m.traffic) && m.traffic > 0 && m.orders > 0 ? m.orders / m.traffic : null;
    const aov = mAov !== null ? mAov : c.aov, cr = mCr !== null ? mCr : c.cr;
    const orders = fin(aov) && aov > 0 ? metaMonth / aov : null;
    const sessions = orders !== null && fin(cr) && cr > 0 ? orders / cr : null;
    const crReq = orders !== null && fin(trafficMonth) && trafficMonth > 0 ? orders / trafficMonth : null;
    return { orders, sessions, crReq };
  }

  function buildPlanBook(res, o) {
    o = o || {};
    if (!res || !res.hasData) throw new Error('No hay proyección para exportar.');
    const { baseYear: by, targetYear: ty } = res, chans = res.channels, ids = chans.map((c) => c.id);
    const used = res.meta.kind === 'custom' ? 'custom' : 'proposed';
    const sh = res.shape || { mode: 'v1', q4Cap: null, smooth: 0, q4: {} };
    const v2 = sh.mode === 'v2';
    const sheets = [];

    // ---------------- Resumen ----------------
    const R = [];
    R.push(title(`Plan ${ty} — ${o.name || 'RevNavigator'}`));
    R.push(note(`Generado ${o.generatedAt || res.today}. Base: ${by} (meses cerrados; los que faltan, del año anterior). Cifras en pesos.`));
    R.push([]);
    R.push(head(['Concepto', 'Valor', 'Detalle']));
    R.push([`Base ${by}`, money(res.base.total), 'Venta de los 4 canales digitales']);
    R.push([`Meta ${ty} en uso`, money(res.meta.total), `Meta ${KIND[used]}; ${pctTxt(res.meta.growth)} contra la base`]);
    if (res.metas && res.metas.proposed) R.push([`Meta propuesta`, money(res.metas.proposed.total), `${pctTxt(res.metas.proposed.growth)} contra la base`]);
    if (res.metas && res.metas.custom) R.push([`Meta personalizada`, money(res.metas.custom.total), `${pctTxt(res.metas.custom.growth)} contra la base`]);
    R.push([`Proyección ${ty} (con tus datos)`, money(res.projection.total), `${pctTxt(res.projection.growth)} contra la base; ritmo reciente de cada canal`]);
    R.push(['Brecha meta − proyección', money(res.gap.total), fin(res.gap.uplift) ? `La meta pide ${pctTxt(res.gap.uplift)} más que la proyección` : '']);
    R.push([]);
    R.push(head(['Canal', `Venta ${by}`, `Meta ${ty}`, 'Crecimiento de la meta', `Proyección ${ty}`, 'Crecimiento proyectado', 'Brecha (meta − proyección)', 'Brecha en puntos de crecimiento',
      `Pedidos ${by}`, `Sesiones ${by}`, `CR ${by}`, `Ticket ${by}`]));
    res.rows.forEach((r) => {
      const c = chans.find((x) => x.id === r.id);
      R.push([r.label, money(r.base), money(r.meta), pct(r.metaGrowth), money(r.proj), pct(r.projGrowth), money(r.gap),
        dec(fin(r.metaGrowth) && fin(r.projGrowth) ? (r.metaGrowth - r.projGrowth) * 100 : null), int(c.orders), int(c.traffic), pct(c.cr), money(c.aov)]);
    });
    const tOrders = sum(chans.map((c) => c.orders)), tTraffic = sum(chans.map((c) => c.traffic));
    R.push([{ v: 'Total', f: 'head' }, money(res.base.total), money(res.meta.total), pct(res.meta.growth), money(res.projection.total), pct(res.projection.growth), money(res.gap.total),
      dec(fin(res.meta.growth) && fin(res.projection.growth) ? (res.meta.growth - res.projection.growth) * 100 : null), int(tOrders), int(tTraffic), pct(tTraffic > 0 ? tOrders / tTraffic : null), money(tOrders > 0 ? res.base.total / tOrders : null)]);
    R.push([]);
    R.push(note('«Sesiones» y «tráfico» son lo mismo en la app. CR = pedidos ÷ sesiones. Ticket = venta ÷ pedidos. Pedidos y sesiones solo cuentan los días con dato de tráfico.'));
    R.push(note('Las sesiones y el CR del total suman unidades distintas (sesiones de web y app, conversaciones de WhatsApp y llamadas entrantes): son referencia, no un CR comparable entre canales.'));
    if (res.warnings && res.warnings.length) { R.push([]); R.push(head(['Avisos de la proyección'])); res.warnings.forEach((w) => R.push([w])); }
    sheets.push({ name: 'Resumen', cols: [34, 18, 18, 16, 18, 16, 22, 20, 14, 14, 11, 12], rows: R, freeze: { row: 0, col: 1 } });

    // ---------------- Drivers: sesiones, ticket, CR, pedidos y pacientes (base contra meta y proyección) ----------------
    if (o.drivers && o.drivers.hasData) {
      const d = o.drivers, V = [];
      const ORDER = ['sessions', 'aov', 'cr', 'orders', 'newPatients', 'recPatients', 'revenue'];
      const cell = (unit, v) => (unit === 'money' ? money(v) : unit === 'pct' ? { v: fin(v) ? v : null, f: 'pct2' } : int(v));
      const dRel = (m, x) => (m.unit === 'pct' ? { v: null } : pct(x.rel));
      const dAbs = (m, x) => (m.unit === 'pct' ? dec(x.abs) : m.unit === 'money' ? money(x.abs) : int(x.abs));
      V.push(title(`Sesiones, ticket, CR, pedidos y pacientes: ${by} contra ${ty}`));
      V.push(note(`Reparto del crecimiento: ${d.mixLabel}. ${d.newShare !== null ? `% de pacientes nuevos en ${ty}: ${pctTxt(d.newShare)}.` : `% de pacientes nuevos en ${ty}: el de ${by}.`} Meta ${KIND[used]}.`));
      V.push(note('Delta = año siguiente contra la base. Brecha = meta menos proyección. Para el CR, las diferencias van en puntos porcentuales (pp). Sesiones y tráfico son lo mismo.'));
      [d.total, ...d.rows].forEach((r) => {
        V.push([]); V.push([{ v: r.label, f: 'title' }]);
        V.push(head(['Métrica', `Base ${by}`, `Proyección ${ty}`, `Meta ${ty}`, `Delta proyección contra ${by} (%)`, `Delta proyección contra ${by} (valor o pp)`, `Delta meta contra ${by} (%)`, `Delta meta contra ${by} (valor o pp)`, 'Brecha meta − proyección (%)', 'Brecha meta − proyección (valor o pp)']));
        ORDER.forEach((k) => { const m = r.metrics.find((x) => x.key === k);
          V.push([m.label + (k === 'newPatients' || k === 'recPatients' ? ' (estimado)' : ''), cell(m.unit, m.base), cell(m.unit, m.proj), cell(m.unit, m.meta), dRel(m, m.dProj), dAbs(m, m.dProj), dRel(m, m.dMeta), dAbs(m, m.dMeta), dRel(m, m.gap), dAbs(m, m.gap)]); });
      });
      V.push([]); V.push(head(['Cómo se calcula']));
      ['Venta = sesiones × CR × ticket y pedidos = sesiones × CR. El factor de crecimiento de la venta (meta o proyección contra la base) se reparte en esos tres motores según el reparto elegido, de forma multiplicativa, así que el producto cuadra con la venta.',
        'Pacientes: «activos por mes» (un paciente que compra en 3 meses cuenta 3 veces; los nuevos son únicos). Recurrentes incluye reactivados. Se estiman con los pedidos y dos razones observadas en el libro de clientes de la base: pedidos por paciente y % de nuevos. Se mantienen constantes en el año siguiente, salvo el % de nuevos si se cambió.',
        'Los pacientes del total digital suman los de cada canal. Como el ID de cliente es el mismo en todos los canales, un paciente que compra en dos canales cuenta dos veces: el total sobrestima pacientes únicos.',
        'El tráfico y el CR del total digital mezclan sesiones, conversaciones y llamadas: son referencia, no un CR comparable.',
        'Es aritmética para dimensionar el esfuerzo, no un pronóstico de retención ni de tráfico.', ...d.notes].forEach((t) => V.push([{ v: t, f: 'wrap' }]));
      sheets.push({ name: 'Drivers', cols: [34, 17, 17, 17, 18, 20, 18, 20, 18, 20], rows: V, freeze: { row: 0, col: 1 } });
    }

    // ---------------- Meta por mes (las dos versiones) ----------------
    const M = [];
    M.push(title(`Meta ${ty} por canal y por mes — las dos versiones`));
    M.push(note(`Ambas reparten la misma meta total (${KIND[used]}). ${v2 ? 'La Versión 2 es la que está elegida en pantalla.' : '«Como hoy» es la que está elegida en pantalla.'}`));
    const block = (label, key, extra) => {
      M.push([]); M.push([{ v: label, f: 'title' }]);
      if (extra) M.push(note(extra));
      M.push(head(['Mes', ...chans.map((c) => c.label), 'Total', `Total ${by} (base)`, `Crecimiento contra ${by}`, 'Peso del mes en el año']));
      const tot = sum(res.monthly.map((m) => m.total[key]));
      res.monthly.forEach((m) => M.push([m.label, ...ids.map((id) => money(m.byChannel[id][key])), money(m.total[key]), money(m.total.base), pct(yoy(m.total[key], m.total.base)), pct(tot > 0 ? m.total[key] / tot : null)]));
      M.push([{ v: 'Total', f: 'head' }, ...ids.map((id) => money(sum(res.monthly.map((m) => m.byChannel[id][key])))), money(tot), money(res.base.total), pct(yoy(tot, res.base.total)), pct(1)]);
    };
    block('Como hoy (forma de la base)', 'metaV1', 'Cada canal reparte su meta con la forma de su propia venta de ' + by + '; por eso el último trimestre pesa lo que pesó entonces.');
    block('Versión 2 (suavizada y con tope al 4.º trimestre)', 'metaV2', `Suavizado general: ${Math.round(sh.smooth * 100)} %. Tope de octubre a diciembre: ${fin(sh.q4Cap) ? pctTxt(sh.q4Cap) + ' del año' : 'sin tope'}.`);
    M.push([]); M.push([{ v: 'Diferencia (Versión 2 − Como hoy)', f: 'title' }]);
    M.push(head(['Mes', ...chans.map((c) => c.label), 'Total']));
    res.monthly.forEach((m) => M.push([m.label, ...ids.map((id) => money(m.byChannel[id].metaV2 - m.byChannel[id].metaV1)), money(m.total.metaV2 - m.total.metaV1)]));
    M.push([]); M.push([{ v: 'Peso del 4.º trimestre (octubre a diciembre) en el año', f: 'title' }]);
    M.push(head(['Concepto', 'Peso']));
    M.push([`Base ${by}`, pct(sh.q4 && sh.q4.base)]); M.push(['Meta como hoy', pct(sh.q4 && sh.q4.v1)]); M.push(['Meta versión 2', pct(sh.q4 && sh.q4.v2)]);
    sheets.push({ name: 'Meta por mes', cols: [34, 17, 17, 17, 17, 18, 18, 16, 14], rows: M, freeze: { row: 0, col: 1 } });

    // ---------------- Una hoja por canal ----------------
    chans.forEach((c, ci) => {
      const r = res.rows.find((x) => x.id === c.id), id = c.id, S = [];
      S.push(title(`${c.label} — venta ${by} contra meta ${ty}`));
      S.push(note(`Meta ${KIND[used]}. Las dos distribuciones mensuales van lado a lado: «hoy» y «v2» (versión 2).`));
      S.push([]);
      S.push(head(['Resumen del canal', 'Valor']));
      S.push([`Venta ${by}`, money(r.base)]); S.push([`Meta ${ty}`, money(r.meta)]); S.push(['Crecimiento de la meta', pct(r.metaGrowth)]);
      S.push([`Proyección ${ty}`, money(r.proj)]); S.push(['Crecimiento proyectado', pct(r.projGrowth)]); S.push(['Brecha (meta − proyección)', money(r.gap)]);
      S.push(['Brecha en puntos de crecimiento', dec(fin(r.metaGrowth) && fin(r.projGrowth) ? (r.metaGrowth - r.projGrowth) * 100 : null)]);
      S.push([`Pedidos ${by}`, int(c.orders)]); S.push([`Sesiones ${by}`, int(c.traffic)]); S.push([`CR ${by}`, pct(c.cr)]); S.push([`Ticket promedio ${by}`, money(c.aov)]);
      S.push([]);
      S.push(head([`Qué tendría que pasar para llegar a la meta, contra la proyección ${ty} (moviendo una sola palanca)`, 'Valor']));
      if (r.needs) {
        S.push(['Más sesiones, con el mismo CR y ticket', pct(r.needs.volumePct)]);
        S.push([`O más CR (puntos porcentuales sobre el CR ${by}), con las mismas sesiones y ticket`, fin(r.needs.crPp) ? dec(r.needs.crPp) : null]);
        S.push(['O más ticket, con las mismas sesiones y CR', pct(r.needs.aovPct)]);
      } else S.push(['La proyección ya alcanza o supera la meta de este canal.', null]);
      S.push([]);
      const h0 = S.length;
      S.push(head(['Mes', `Venta ${by}`, 'Origen del dato', `Meta ${ty} hoy`, `Meta ${ty} v2`, 'Crecim. hoy', 'Crecim. v2', `Proyección ${ty}`, 'Brecha hoy', 'Brecha v2',
        `Pedidos ${by}`, `Sesiones ${by}`, `CR ${by}`, 'Pedidos necesarios hoy', 'Pedidos necesarios v2', 'Sesiones necesarias hoy', 'Sesiones necesarias v2', 'CR necesario hoy (mismas sesiones)', 'CR necesario v2 (mismas sesiones)']));
      const acc = { o1: 0, o2: 0, s1: 0, s2: 0, ok1: true, ok2: true };
      res.monthly.forEach((m, mi) => {
        const b = c.months[mi], x = m.byChannel[id], d1 = drivers(c, x.metaV1, b), d2 = drivers(c, x.metaV2, b);
        [[d1, 'o1', 's1', 'ok1'], [d2, 'o2', 's2', 'ok2']].forEach(([d, o, s, ok]) => { if (d.orders === null || d.sessions === null) acc[ok] = false; else { acc[o] += Math.round(d.orders); acc[s] += Math.round(d.sessions); } });
        S.push([m.label, money(b.revenue), SRC[b.source] || b.source, money(x.metaV1), money(x.metaV2), pct(yoy(x.metaV1, b.revenue)), pct(yoy(x.metaV2, b.revenue)), money(x.proj), money(x.metaV1 - x.proj), money(x.metaV2 - x.proj),
          int(b.orders), int(b.traffic), pct(b.traffic > 0 && b.orders > 0 ? b.orders / b.traffic : null), int(d1.orders), int(d2.orders), int(d1.sessions), int(d2.sessions), pct(d1.crReq), pct(d2.crReq)]);
      });
      const T = res.monthly.map((m) => m.byChannel[id]), t1 = sum(T.map((x) => x.metaV1)), t2 = sum(T.map((x) => x.metaV2)), tp = sum(T.map((x) => x.proj));
      const tot = (ok, o, s) => (ok ? { orders: o, sessions: s, crReq: fin(c.traffic) && c.traffic > 0 ? o / c.traffic : null } : { orders: null, sessions: null, crReq: null });
      const D1 = tot(acc.ok1, acc.o1, acc.s1), D2 = tot(acc.ok2, acc.o2, acc.s2);
      S.push([{ v: 'Total', f: 'head' }, money(c.revenue), '', money(t1), money(t2), pct(yoy(t1, c.revenue)), pct(yoy(t2, c.revenue)), money(tp), money(t1 - tp), money(t2 - tp),
        int(c.orders), int(c.traffic), pct(c.cr), int(D1.orders), int(D2.orders), int(D1.sessions), int(D2.sessions), pct(D1.crReq), pct(D2.crReq)]);
      S.push([]);
      S.push(note(`Pedidos necesarios = meta del mes ÷ ticket de ese mes en ${by}. Sesiones necesarias = pedidos necesarios ÷ CR de ese mes en ${by}. CR necesario = pedidos necesarios ÷ sesiones del mismo mes de ${by}. El total suma los 12 meses. Si a un mes le falta dato, usa el ticket y el CR del año completo.`));
      S.push(note('Estos «necesarios» mueven un solo motor. La hoja Drivers reparte el crecimiento entre sesiones, CR y ticket, por eso sus pedidos de meta no coinciden con estos.'));
      S.push(note('Es aritmética para dimensionar el esfuerzo, no un pronóstico: supone que las otras palancas se quedan como en el año base.'));
      if (c.months.some((x) => x.source !== 'real')) S.push(note(`Meses con origen «Año anterior» o «Sin dato»: ${by} aún no los cierra; su venta, pedidos y sesiones vienen del año anterior (o faltan).`));
      sheets.push({ name: safe(c.label) || `Canal ${ci + 1}`, cols: [34, 16, 14, 17, 17, 11, 11, 17, 16, 16, 12, 13, 9, 14, 14, 15, 15, 16, 16], rows: S, freeze: { row: h0 + 1, col: 1 } });
    });

    // ---------------- Supuestos ----------------
    const A = [];
    A.push(title('Supuestos y cómo leer este archivo'));
    A.push([]);
    [
      `Base: meses cerrados de ${by} (con al menos 90 % de los días con dato). Los meses que faltan se toman del mismo mes de ${by - 1}; cada hoja de canal marca el origen de cada mes.`,
      `Meta ${ty}: ${KIND[used]}. Se reparte entre canales con las participaciones elegidas en la proyección.`,
      `Proyección ${ty}: ritmo reciente de cada canal contra el año anterior, con el tope de crecimiento de la calibración. Es la lectura con tus datos, no una promesa.`,
      `Distribución mensual «Como hoy»: cada canal reparte su meta con la forma de su venta de ${by} (o la forma calibrada, si se cambió el método de forma).`,
      `Distribución mensual «Versión 2»: primero se mezcla esa forma con una forma pareja (peso de cada mes = sus días) según el suavizado (${Math.round(sh.smooth * 100)} %); después, si octubre a diciembre pesan más que el tope (${fin(sh.q4Cap) ? pctTxt(sh.q4Cap) : 'sin tope'}), se bajan a ese tope y lo que sobra se reparte en los otros nueve meses en proporción a su peso. Aplica a la meta; la proyección no cambia.`,
      'Las dos versiones suman exactamente la misma meta anual por canal; solo cambia cuánto cae en cada mes.',
      'Sesiones y tráfico son lo mismo. CR = pedidos ÷ sesiones. Ticket = venta ÷ pedidos.',
      'Drivers por mes (hojas de canal): pedidos y sesiones necesarias usan el ticket y el CR de ese mismo mes del año base (o los del año completo si al mes le falta dato); el CR necesario usa las sesiones del mismo mes. Mueven una sola palanca a la vez.',
      'Los pedidos y las sesiones del año base suman solo los días que traen dato de tráfico; si un canal no reporta tráfico, sus drivers quedan vacíos.',
    ].forEach((t) => A.push([{ v: t, f: 'wrap' }]));
    sheets.push({ name: 'Supuestos', cols: [130], rows: A });
    return { sheets };
  }

  function fileName(res) { return `plan_${res && res.targetYear ? res.targetYear : 'proximo_anio'}_${FP.promotionExport && FP.promotionExport.fileStamp ? FP.promotionExport.fileStamp() : new Date().toISOString().slice(0, 10)}.xlsx`; }

  FP.planExport = { buildPlanBook, fileName, drivers };
})(typeof window !== 'undefined' ? window : globalThis);
