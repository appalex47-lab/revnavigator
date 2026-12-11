/**
 * planExport.js — Excel «Plan del año siguiente» a partir del resultado de FP.projection.build().
 *
 * Hojas: Cómo leer (qué es, qué trae cada hoja, glosario y supuestos) · Resumen · Motores (tráfico, ticket, conversión, pedidos y pacientes: base, proyección, meta, deltas y brecha) · Meta por mes (las dos versiones) · una hoja por canal (venta del año base contra la meta, crecimiento, brecha y pedidos/tráfico necesarios).
 * Los textos siguen la guía de lenguaje claro: un concepto, un nombre (tráfico, conversión, ticket promedio, V1/V2); cada encabezado con su unidad; la dirección de cada cambio explícita.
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
  const KIND = { proposed: 'calculada: venta del año base por el crecimiento elegido', custom: 'fijada: la cifra exacta que se pidió' };
  const pctTxt = (v) => (fin(v) ? `${(v * 100).toFixed(1).replace(/\.0$/, '')} %` : '—');
  /** «12 % más» / «5 % menos» / «igual»: la dirección siempre explícita. */
  const chg = (g) => (!fin(g) ? 'sin comparación' : Math.abs(g) < 0.0005 ? 'igual' : `${pctTxt(Math.abs(g))} ${g > 0 ? 'más' : 'menos'}`);
  const cap1 = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  const srcTxt = (src, by) => ({ real: `Real de ${by}`, prior_year: `Mismo mes de ${by - 1} (${by} aún no cierra)`, missing: 'Sin dato' })[src] || src;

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
    const V1 = `V1 (como ${by})`, V2N = 'V2 (suavizada)';
    const capTxt = fin(sh.q4Cap) ? pctTxt(sh.q4Cap) : null;
    const PCL = FP.projectionCalibration && fin(FP.projectionCalibration.MAX_GROWTH) ? FP.projectionCalibration : null;
    const sheets = [];

    // ---------------- Cómo leer este archivo (va primero) ----------------
    const L = [];
    L.push(title(`Cómo leer este archivo — Plan de venta digital ${ty}`));
    L.push(note(`Generado el ${o.generatedAt || res.today} con ${o.name || 'RevNavigator'}. Todas las cifras de dinero están en pesos.`));
    L.push([]);
    L.push(head(['Qué es']));
    [`Este archivo compara tres cifras de venta de los 4 canales digitales (Ecommerce, App, WhatsApp y Llamadas):`,
      `• Venta ${by}: lo que se vendió en ${by}. Los meses que ${by} aún no cierra se toman del mismo mes de ${by - 1}.`,
      `• Meta ${ty}: lo que se pide vender en ${ty}.`,
      `• Proyección ${ty}: lo que se vendería en ${ty} si cada canal sigue su ritmo reciente.`,
      `La diferencia entre la meta y la proyección es la brecha: lo que falta vender para llegar a la meta.`].forEach((t) => L.push([{ v: t, f: 'wrap' }]));
    L.push([]);
    L.push(head(['Qué trae cada hoja']));
    ['Resumen: las cifras del año, en total y por canal.',
      ...(o.drivers && o.drivers.hasData ? [`Motores: cómo tendrían que moverse el tráfico, la conversión, el ticket, los pedidos y los pacientes para llegar a la meta y a la proyección.`] : []),
      `Meta por mes: la meta de cada mes y canal, en dos versiones: ${V1} y ${V2N}.`,
      `Una hoja por canal: venta ${by}, meta y proyección de cada mes, y cuántos pedidos y cuánto tráfico harían falta cada mes.`].forEach((t) => L.push([{ v: t, f: 'wrap' }]));
    L.push([]);
    L.push(head(['Glosario', 'Qué significa']));
    [['Meta', `Lo que se pide vender. Esta meta es ${KIND[used]}.`],
      ['Proyección', 'Lo que se vendería con el ritmo reciente de cada canal. Es una estimación con los datos reales, no una promesa.'],
      ['Brecha', 'Meta menos proyección. Positiva: falta vender esa cantidad. Negativa: la proyección ya supera la meta.'],
      ['Tráfico', 'Las visitas o contactos de cada canal: sesiones en Ecommerce y App, conversaciones iniciadas en WhatsApp y llamadas entrantes en Llamadas.'],
      ['Pedidos', 'Compras hechas.'],
      ['Conversión', 'Pedidos ÷ tráfico. Por ejemplo, 2 % = 2 pedidos por cada 100 visitas o contactos.'],
      ['Ticket promedio', 'Venta ÷ pedidos: cuánto deja en promedio cada pedido.'],
      ['Puntos porcentuales', 'Diferencia entre dos porcentajes. Pasar de 1.5 % a 1.7 % de conversión es subir 0.2 puntos (no 0.2 %).'],
      ['Participación', 'Qué parte del total corresponde a un canal.'],
      [V1, `Reparte la meta del año en los meses con la misma forma que tuvo la venta de ${by}: un mes fuerte en ${by} es fuerte en ${ty}.`],
      [V2N, `Reparte la meta de forma más pareja entre los meses${capTxt ? ` y no deja que octubre a diciembre pasen de ${capTxt} del año` : ''}.`],
      ['Pacientes nuevos', 'Personas que compran por primera vez (estimado).'],
      ['Pacientes que repiten', 'Personas que ya habían comprado antes, incluidas las que regresan después de mucho tiempo (estimado).'],
      ['Estimado', 'Cifra calculada con supuestos, no medida directamente.']].forEach(([a, b]) => L.push([a, { v: b, f: 'wrap' }]));
    L.push([]);
    L.push(head(['Supuestos (cómo se calcularon las cifras)']));
    [`Venta ${by}: se usan los meses cerrados de ${by} (con dato en al menos 90 % de sus días). Cada hoja de canal dice de dónde sale el dato de cada mes.`,
      `Meta ${ty}: ${KIND[used]}. Se reparte entre canales con las participaciones elegidas en la app.`,
      `Proyección ${ty}: toma cuánto creció cada canal en sus meses recientes contra el año anterior y lo aplica a todo ${ty}. Un ritmo de pocos meses no suele durar un año, así que el crecimiento se limita${PCL ? ` a un rango de ${pctTxt(-PCL.MIN_GROWTH)} menos a ${pctTxt(PCL.MAX_GROWTH)} más por año` : ''}. Si un canal pega en ese límite, la hoja Resumen lo avisa.`,
      `${V2N}: primero mezcla la forma de ${by} con un reparto parejo por días (${Math.round(sh.smooth * 100)} % parejo). ${capTxt ? `Después, si octubre a diciembre pesan más de ${capTxt} del año, los baja a ese tope y reparte lo que sobra en los otros nueve meses.` : 'No tiene tope para octubre a diciembre.'} Solo cambia la meta, no la proyección.`,
      'Las dos versiones suman la misma meta del año en cada canal. Solo cambia cuánto le toca a cada mes.',
      `Pedidos y tráfico necesarios (hojas de canal): usan el ticket y la conversión del mismo mes de ${by}. Si a un mes le falta dato, usan los del año completo. Mueven un solo motor a la vez.`,
      'Los pedidos y el tráfico solo cuentan los días que traen dato de tráfico. Si un canal no reporta tráfico, sus cálculos de pedidos y tráfico quedan vacíos.',
      'Los totales de tráfico y conversión suman unidades distintas (sesiones, conversaciones y llamadas). Sirven de referencia, pero no se comparan entre canales.'].forEach((t) => L.push([{ v: t, f: 'wrap' }]));
    sheets.push({ name: 'Cómo leer', cols: [34, 110], rows: L });

    // ---------------- Resumen ----------------
    const R = [];
    R.push(title(`Plan de venta digital ${ty}: resumen`));
    R.push(note(`Generado el ${o.generatedAt || res.today}. Cifras en pesos. Las palabras se explican en la hoja «Cómo leer».`));
    R.push([]);
    R.push(head(['Concepto', 'Monto ($)', 'Qué significa']));
    R.push([`Venta ${by}`, money(res.base.total), `Lo que vendieron los 4 canales digitales en ${by}.`]);
    R.push([`Meta ${ty}`, money(res.meta.total), `Lo que se pide vender en ${ty}. Es ${chg(res.meta.growth)} que ${by}.`]);
    if (res.metas && res.metas.proposed && used !== 'proposed') R.push([`Meta calculada (no se usa)`, money(res.metas.proposed.total), `${cap1(chg(res.metas.proposed.growth))} que ${by}. Solo como referencia.`]);
    if (res.metas && res.metas.custom && used !== 'custom') R.push([`Meta fijada (no se usa)`, money(res.metas.custom.total), `${cap1(chg(res.metas.custom.growth))} que ${by}. Solo como referencia.`]);
    R.push([`Proyección ${ty}`, money(res.projection.total), `Lo que se vendería si cada canal sigue su ritmo reciente. Es ${chg(res.projection.growth)} que ${by}.`]);
    R.push(['Brecha (meta − proyección)', money(res.gap.total), fin(res.gap.total) && res.gap.total > 0 ? `Lo que falta vender sobre la proyección para llegar a la meta. La meta pide ${pctTxt(res.gap.uplift)} más que la proyección.` : 'La proyección ya alcanza o supera la meta.']);
    R.push([]);
    R.push(head(['Canal', `Participación en la venta ${by} (%)`, `Participación en la meta ${ty} (%)`, `Venta ${by} ($)`, `Meta ${ty} ($)`, `Meta contra ${by} (%)`, `Proyección ${ty} ($)`, `Proyección contra ${by} (%)`, 'Brecha: meta − proyección ($)', 'Brecha en puntos de crecimiento',
      `Pedidos ${by}`, `Tráfico ${by}`, `Conversión ${by} (%)`, `Ticket promedio ${by} ($)`]));
    res.rows.forEach((r) => {
      const c = chans.find((x) => x.id === r.id);
      R.push([r.label, pct(res.base.total > 0 ? r.base / res.base.total : null), pct(res.meta.total > 0 ? r.meta / res.meta.total : null), money(r.base), money(r.meta), pct(r.metaGrowth), money(r.proj), pct(r.projGrowth), money(r.gap),
        dec(fin(r.metaGrowth) && fin(r.projGrowth) ? (r.metaGrowth - r.projGrowth) * 100 : null), int(c.orders), int(c.traffic), pct(c.cr), money(c.aov)]);
    });
    const tOrders = sum(chans.map((c) => c.orders)), tTraffic = sum(chans.map((c) => c.traffic));
    R.push([{ v: 'Total', f: 'head' }, pct(1), pct(1), money(res.base.total), money(res.meta.total), pct(res.meta.growth), money(res.projection.total), pct(res.projection.growth), money(res.gap.total),
      dec(fin(res.meta.growth) && fin(res.projection.growth) ? (res.meta.growth - res.projection.growth) * 100 : null), int(tOrders), int(tTraffic), pct(tTraffic > 0 ? tOrders / tTraffic : null), money(tOrders > 0 ? res.base.total / tOrders : null)]);
    R.push([]);
    R.push(note('Brecha positiva: falta vender esa cantidad. Negativa: la proyección del canal ya supera su meta.'));
    R.push(note('Brecha en puntos de crecimiento: cuánto más (o menos) crece la meta que la proyección. Ejemplo: meta +12 % y proyección +9 % dan 3 puntos.'));
    R.push(note('El tráfico y la conversión del total suman sesiones, conversaciones y llamadas. Sirven de referencia, pero no se comparan entre canales.'));
    if (res.warnings && res.warnings.length) { R.push([]); R.push(head(['Avisos: revisa esto antes de usar las cifras'])); res.warnings.forEach((w) => R.push([w])); }
    sheets.push({ name: 'Resumen', cols: [34, 16, 16, 18, 18, 14, 18, 14, 20, 16, 12, 14, 13, 14], rows: R, freeze: { row: 0, col: 1 } });

    // ---------------- Motores: tráfico, conversión, ticket, pedidos y pacientes ----------------
    if (o.drivers && o.drivers.hasData) {
      const d = o.drivers, V = [];
      const ORDER = ['sessions', 'aov', 'cr', 'orders', 'newPatients', 'recPatients', 'revenue'];
      const LBL = { sessions: 'Tráfico', aov: 'Ticket promedio ($)', cr: 'Conversión (%)', orders: 'Pedidos', newPatients: 'Pacientes nuevos (estimado)', recPatients: 'Pacientes que repiten (estimado)', revenue: 'Venta ($)' };
      const cell = (unit, v) => (unit === 'money' ? money(v) : unit === 'pct' ? { v: fin(v) ? v : null, f: 'pct2' } : int(v));
      const dRel = (m, x) => (m.unit === 'pct' ? { v: null } : pct(x.rel));
      const dAbs = (m, x) => (m.unit === 'pct' ? dec(x.abs) : m.unit === 'money' ? money(x.abs) : int(x.abs));
      V.push(title(`Motores de la venta: cómo tendrían que moverse de ${by} a ${ty}`));
      V.push(note(`Venta = tráfico × conversión × ticket promedio. Esta hoja reparte el crecimiento de la venta entre esos tres motores: ${d.mixLabel.toLowerCase()}.`));
      V.push(note(`${d.newShare !== null ? `Pacientes nuevos en ${ty}: ${pctTxt(d.newShare)} del total.` : `Pacientes nuevos en ${ty}: la misma proporción que en ${by}.`} Meta ${KIND[used]}.`));
      V.push(note('Para la conversión, las diferencias van en puntos porcentuales (ver «Cómo leer»). Para lo demás, en la misma unidad de la fila.'));
      [d.total, ...d.rows].forEach((r) => {
        V.push([]); V.push([{ v: r.label, f: 'title' }]);
        V.push(head(['Motor', `${by} (real)`, `Proyección ${ty}`, `Meta ${ty}`, `Proyección contra ${by} (%)`, `Proyección contra ${by} (diferencia)`, `Meta contra ${by} (%)`, `Meta contra ${by} (diferencia)`, 'Meta contra proyección (%)', 'Meta contra proyección (diferencia)']));
        ORDER.forEach((k) => { const m = r.metrics.find((x) => x.key === k);
          V.push([LBL[k] || m.label, cell(m.unit, m.base), cell(m.unit, m.proj), cell(m.unit, m.meta), dRel(m, m.dProj), dAbs(m, m.dProj), dRel(m, m.dMeta), dAbs(m, m.dMeta), dRel(m, m.gap), dAbs(m, m.gap)]); });
      });
      V.push([]); V.push(head(['Cómo se calcula']));
      ['El crecimiento de la venta se reparte entre tráfico, conversión y ticket según el reparto elegido. Los tres se multiplican, así que juntos dan exactamente la venta.',
        'Pedidos = tráfico × conversión.',
        'Pacientes: se cuentan por mes (quien compra en 3 meses cuenta 3 veces; los nuevos cuentan una sola vez). Se estiman con dos datos del año base: pedidos por paciente y porcentaje de nuevos.',
        'El total digital de pacientes suma los de cada canal. Quien compra en dos canales cuenta dos veces, así que el total es mayor que el número de personas distintas.',
        'El tráfico y la conversión del total digital suman sesiones, conversaciones y llamadas. Sirven de referencia, pero no se comparan entre canales.',
        'Las hojas de canal calculan otra cosa: cuántos pedidos y cuánto tráfico harían falta moviendo un solo motor. Por eso sus pedidos no coinciden con los de esta hoja.',
        'Son cuentas para dimensionar el esfuerzo, no un pronóstico de tráfico ni de clientes.', ...d.notes].forEach((t) => V.push([{ v: t, f: 'wrap' }]));
      sheets.push({ name: 'Motores', cols: [34, 17, 17, 17, 18, 20, 18, 20, 18, 20], rows: V, freeze: { row: 0, col: 1 } });
    }

    // ---------------- Meta por mes (las dos versiones) ----------------
    const M = [];
    M.push(title(`Meta ${ty} por mes y por canal, en dos versiones`));
    M.push(note(`Las dos versiones reparten la misma meta del año. Solo cambia cuánto le toca a cada mes. En la app está elegida la versión ${v2 ? V2N : V1}.`));
    const block = (label, key, extra) => {
      M.push([]); M.push([{ v: label, f: 'title' }]);
      if (extra) M.push(note(extra));
      M.push(head(['Mes', ...chans.map((c) => `${c.label} ($)`), 'Total ($)', `Venta ${by} ($)`, `Total contra ${by} (%)`, 'Peso del mes en el año (%)']));
      const tot = sum(res.monthly.map((m) => m.total[key]));
      res.monthly.forEach((m) => M.push([m.label, ...ids.map((id) => money(m.byChannel[id][key])), money(m.total[key]), money(m.total.base), pct(yoy(m.total[key], m.total.base)), pct(tot > 0 ? m.total[key] / tot : null)]));
      M.push([{ v: 'Total', f: 'head' }, ...ids.map((id) => money(sum(res.monthly.map((m) => m.byChannel[id][key])))), money(tot), money(res.base.total), pct(yoy(tot, res.base.total)), pct(1)]);
    };
    block(V1, 'metaV1', `Cada canal reparte su meta con la forma que tuvo su venta en ${by}: un mes fuerte en ${by} es fuerte en ${ty}.`);
    block(V2N, 'metaV2', `Mezcla la forma de ${by} con un reparto parejo por días (${Math.round(sh.smooth * 100)} % parejo).${capTxt ? ` Octubre a diciembre no pasan de ${capTxt} del año.` : ' Sin tope para octubre a diciembre.'}`);
    M.push([]); M.push([{ v: 'Diferencia entre versiones (V2 − V1)', f: 'title' }]);
    M.push(note('Positivo: la versión 2 pide más ese mes. Negativo: pide menos.'));
    M.push(head(['Mes', ...chans.map((c) => `${c.label} ($)`), 'Total ($)']));
    res.monthly.forEach((m) => M.push([m.label, ...ids.map((id) => money(m.byChannel[id].metaV2 - m.byChannel[id].metaV1)), money(m.total.metaV2 - m.total.metaV1)]));
    M.push([]); M.push([{ v: 'Cuánto pesan octubre, noviembre y diciembre en el año', f: 'title' }]);
    M.push(head(['Concepto', 'Peso (%)']));
    M.push([`Venta ${by}`, pct(sh.q4 && sh.q4.base)]); M.push([`Meta ${V1}`, pct(sh.q4 && sh.q4.v1)]); M.push([`Meta ${V2N}`, pct(sh.q4 && sh.q4.v2)]);
    sheets.push({ name: 'Meta por mes', cols: [34, 17, 17, 17, 17, 18, 18, 16, 14], rows: M, freeze: { row: 0, col: 1 } });

    // ---------------- Una hoja por canal ----------------
    chans.forEach((c, ci) => {
      const r = res.rows.find((x) => x.id === c.id), id = c.id, S = [];
      S.push(title(`${c.label}: venta ${by} contra meta ${ty}`));
      S.push(note(`La meta de cada mes va en sus dos versiones: ${V1} y ${V2N}. Las palabras se explican en la hoja «Cómo leer».`));
      S.push([]);
      S.push(head(['Resumen del canal', 'Valor']));
      S.push([`Venta ${by} ($)`, money(r.base)]); S.push([`Meta ${ty} ($)`, money(r.meta)]); S.push([`Meta contra ${by} (%)`, pct(r.metaGrowth)]);
      S.push([`Proyección ${ty} ($)`, money(r.proj)]); S.push([`Proyección contra ${by} (%)`, pct(r.projGrowth)]); S.push(['Brecha: meta − proyección ($)', money(r.gap)]);
      S.push(['Brecha en puntos de crecimiento', dec(fin(r.metaGrowth) && fin(r.projGrowth) ? (r.metaGrowth - r.projGrowth) * 100 : null)]);
      S.push([`Pedidos ${by}`, int(c.orders)]); S.push([`Tráfico ${by}`, int(c.traffic)]); S.push([`Conversión ${by} (%)`, pct(c.cr)]); S.push([`Ticket promedio ${by} ($)`, money(c.aov)]);
      S.push([]);
      S.push(head([`Para llegar a la meta moviendo un solo motor: cuánto tendría que subir sobre la proyección ${ty}`, 'Valor']));
      if (r.needs) {
        S.push(['Tráfico (%), con la misma conversión y ticket', pct(r.needs.volumePct)]);
        S.push([`O conversión (puntos porcentuales sobre la de ${by}), con el mismo tráfico y ticket`, fin(r.needs.crPp) ? dec(r.needs.crPp) : null]);
        S.push(['O ticket promedio (%), con el mismo tráfico y conversión', pct(r.needs.aovPct)]);
      } else S.push(['No hace falta: la proyección de este canal ya alcanza o supera su meta.', null]);
      S.push([]);
      const h0 = S.length;
      S.push(head(['Mes', `Venta ${by} ($)`, `De dónde sale el dato de ${by}`, `Meta ${ty} V1 ($)`, `Meta ${ty} V2 ($)`, `V1 contra ${by} (%)`, `V2 contra ${by} (%)`, `Proyección ${ty} ($)`, 'Brecha V1: meta − proyección ($)', 'Brecha V2: meta − proyección ($)',
        `Pedidos ${by}`, `Tráfico ${by}`, `Conversión ${by} (%)`, 'Pedidos necesarios V1', 'Pedidos necesarios V2', 'Tráfico necesario V1', 'Tráfico necesario V2', 'Conversión necesaria V1 (mismo tráfico)', 'Conversión necesaria V2 (mismo tráfico)']));
      const acc = { o1: 0, o2: 0, s1: 0, s2: 0, ok1: true, ok2: true };
      res.monthly.forEach((m, mi) => {
        const b = c.months[mi], x = m.byChannel[id], d1 = drivers(c, x.metaV1, b), d2 = drivers(c, x.metaV2, b);
        [[d1, 'o1', 's1', 'ok1'], [d2, 'o2', 's2', 'ok2']].forEach(([d, o, s, ok]) => { if (d.orders === null || d.sessions === null) acc[ok] = false; else { acc[o] += Math.round(d.orders); acc[s] += Math.round(d.sessions); } });
        S.push([m.label, money(b.revenue), srcTxt(b.source, by), money(x.metaV1), money(x.metaV2), pct(yoy(x.metaV1, b.revenue)), pct(yoy(x.metaV2, b.revenue)), money(x.proj), money(x.metaV1 - x.proj), money(x.metaV2 - x.proj),
          int(b.orders), int(b.traffic), pct(b.traffic > 0 && b.orders > 0 ? b.orders / b.traffic : null), int(d1.orders), int(d2.orders), int(d1.sessions), int(d2.sessions), pct(d1.crReq), pct(d2.crReq)]);
      });
      const T = res.monthly.map((m) => m.byChannel[id]), t1 = sum(T.map((x) => x.metaV1)), t2 = sum(T.map((x) => x.metaV2)), tp = sum(T.map((x) => x.proj));
      const tot = (ok, o, s) => (ok ? { orders: o, sessions: s, crReq: fin(c.traffic) && c.traffic > 0 ? o / c.traffic : null } : { orders: null, sessions: null, crReq: null });
      const D1 = tot(acc.ok1, acc.o1, acc.s1), D2 = tot(acc.ok2, acc.o2, acc.s2);
      S.push([{ v: 'Total', f: 'head' }, money(c.revenue), '', money(t1), money(t2), pct(yoy(t1, c.revenue)), pct(yoy(t2, c.revenue)), money(tp), money(t1 - tp), money(t2 - tp),
        int(c.orders), int(c.traffic), pct(c.cr), int(D1.orders), int(D2.orders), int(D1.sessions), int(D2.sessions), pct(D1.crReq), pct(D2.crReq)]);
      S.push([]);
      S.push(note(`Pedidos necesarios = meta del mes ÷ ticket promedio de ese mes en ${by}.`));
      S.push(note(`Tráfico necesario = pedidos necesarios ÷ conversión de ese mes en ${by}.`));
      S.push(note(`Conversión necesaria = pedidos necesarios ÷ tráfico del mismo mes de ${by}. El total suma los 12 meses.`));
      S.push(note('Cada cálculo mueve un solo motor y deja los otros como estaban. Son cuentas para dimensionar el esfuerzo, no un pronóstico.'));
      if (c.months.some((x) => x.source !== 'real')) S.push(note(`Algunos meses no tienen dato real de ${by} porque ${by} aún no los cierra. Para esos meses se usa el mismo mes de ${by - 1}.`));
      sheets.push({ name: safe(c.label) || `Canal ${ci + 1}`, cols: [34, 16, 22, 17, 17, 11, 11, 17, 16, 16, 12, 13, 11, 14, 14, 15, 15, 16, 16], rows: S, freeze: { row: h0 + 1, col: 1 } });
    });
    return { sheets };
  }

  function fileName(res) { return `plan_${res && res.targetYear ? res.targetYear : 'proximo_anio'}_${FP.promotionExport && FP.promotionExport.fileStamp ? FP.promotionExport.fileStamp() : new Date().toISOString().slice(0, 10)}.xlsx`; }

  FP.planExport = { buildPlanBook, fileName, drivers };
})(typeof window !== 'undefined' ? window : globalThis);
