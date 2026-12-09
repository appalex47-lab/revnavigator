/**
 * projectionDrivers.js — Metas de sesiones, conversión, ticket, pedidos y pacientes (nuevos y recurrentes) del año siguiente,
 * contra la base del año actual: delta contra la base y brecha entre la meta y la proyección. Puro: sin DOM, red ni almacenamiento.
 *
 * Idea: venta = sesiones × CR × ticket, y pedidos = sesiones × CR. La meta (o la proyección) pide crecer la venta un factor g = venta 2027 ÷ venta base.
 * Ese factor se reparte en los tres motores con un reparto elegido (`mix`), en forma multiplicativa, así que el producto cuadra con la venta:
 *     sesiones × g^wTráfico · CR × g^wCR · ticket × g^wTicket   (wTráfico + wCR + wTicket = 1)
 *   - 'even'        un tercio a cada motor (por defecto; supuesto neutro, no un pronóstico)
 *   - 'traffic'     todo por tráfico (CR y ticket quedan como en la base)
 *   - 'traffic_cr'  mitad tráfico, mitad conversión (ticket igual)
 *   - 'aov'         todo por ticket
 *   Un canal sin sesiones en la base no tiene CR ni sesiones; sus pedidos crecen con g^(wTráfico + wCR) y su ticket con g^wTicket.
 *
 * Pacientes (clientes): salen del libro de clientes de la base. Se usan solo DOS razones observadas, por canal:
 *   - pedidos por paciente activo-mes = pedidos del libro ÷ pacientes activos (suma de cada mes)
 *   - % de nuevos = pacientes nuevos ÷ pacientes activos (suma de cada mes)
 *   «Recurrentes» incluye reactivados (todo el que no es nuevo). La cifra es «pacientes activos-mes»: un paciente que compra en 3 meses cuenta 3 veces;
 *   los nuevos sí son únicos (se es nuevo en un solo mes). Pacientes base = pedidos base ÷ pedidos por paciente (estimado: los meses que se toman del año
 *   anterior no tienen libro del año base). En el año siguiente, los pedidos por paciente se quedan como en la base y el % de nuevos también,
 *   salvo que se indique `newShare`. Es una mezcla constante, no un pronóstico de retención.
 *   Sin libro de clientes, las dos filas de pacientes salen vacías con su aviso.
 *
 *   build(res, { mix, newShare, cust }) → { mix, rows:[ { id, label, metrics:[{key,label,unit,base,proj,meta,dProj,dMeta,gap,available,note}] } ], total, notes }
 *   custSummary(analysis) → { orders, patientMonths, newPatients, reliable } | null   (de FP.customerEngine.analyze)
 */
(function (root) {
  'use strict';
  const FP = (root.FP = root.FP || {});
  const fin = (v) => typeof v === 'number' && Number.isFinite(v);
  const MIXES = {
    even: { label: 'Parejo: un tercio a tráfico, conversión y ticket', t: 1 / 3, cr: 1 / 3, aov: 1 / 3 },
    traffic: { label: 'Todo por tráfico (CR y ticket como en la base)', t: 1, cr: 0, aov: 0 },
    traffic_cr: { label: 'Mitad tráfico, mitad conversión (ticket igual)', t: 0.5, cr: 0.5, aov: 0 },
    aov: { label: 'Todo por ticket (tráfico y CR como en la base)', t: 0, cr: 0, aov: 1 },
  };
  const KEYS = [['revenue', 'Venta', 'money'], ['sessions', 'Sesiones (tráfico)', 'int'], ['cr', 'Conversión (CR)', 'pct'], ['aov', 'Ticket promedio', 'money'],
    ['orders', 'Pedidos', 'int'], ['newPatients', 'Pacientes nuevos', 'int'], ['recPatients', 'Pacientes recurrentes', 'int']];

  /** Resumen del libro de clientes para un canal y el año base (suma mensual). null si no hay libro o no hay meses. */
  function custSummary(a) {
    if (!a || a.status !== 'ok' || !Array.isArray(a.monthly) || !a.monthly.length) return null;
    let orders = 0, pm = 0, nw = 0, reliable = true;
    a.monthly.forEach((m) => { orders += m.orders.total; pm += m.customers.total; nw += m.customers.new; if (!m.reliableNew) reliable = false; });
    return pm > 0 ? { orders, patientMonths: pm, newPatients: nw, reliable } : null;
  }

  const diff = (v1, v0, unit) => {
    if (!fin(v1) || !fin(v0)) return { abs: null, rel: null };
    return unit === 'pct' ? { abs: (v1 - v0) * 100, rel: null } : { abs: v1 - v0, rel: v0 !== 0 ? v1 / v0 - 1 : null };
  };

  /** Un escenario (meta o proyección) de un canal: factor de venta g → sesiones, CR, ticket, pedidos y pacientes. */
  function scenario(b, g, w, cs, newShare) {
    const hasS = fin(b.sessions) && b.sessions > 0 && fin(b.orders) && b.orders > 0;
    const o = { revenue: fin(g) && fin(b.revenue) ? b.revenue * g : null, sessions: null, cr: null, aov: null, orders: null, newPatients: null, recPatients: null };
    if (!fin(g) || !(g > 0) || !fin(b.revenue) || !(b.orders > 0)) return o;
    const f = (x) => Math.pow(g, x);
    if (hasS) { o.sessions = b.sessions * f(w.t); o.cr = b.cr * f(w.cr); o.orders = o.sessions * o.cr; }
    else o.orders = b.orders * f(w.t + w.cr);
    o.aov = b.aov * f(w.aov);
    if (cs && cs.opp > 0) {
      const p = o.orders / cs.opp, ns = fin(newShare) ? newShare : cs.ns;
      o.newPatients = p * ns; o.recPatients = p * (1 - ns);
    }
    return o;
  }

  function baseOf(c, cs) {
    const hasS = fin(c.traffic) && c.traffic > 0 && c.orders > 0;
    const b = { revenue: c.revenue, orders: c.orders > 0 ? c.orders : null, sessions: hasS ? c.traffic : null, cr: hasS ? c.orders / c.traffic : null, aov: c.orders > 0 ? c.revenue / c.orders : null, newPatients: null, recPatients: null };
    if (cs && cs.opp > 0 && b.orders) { const p = b.orders / cs.opp; b.newPatients = p * cs.ns; b.recPatients = p * (1 - cs.ns); }
    return b;
  }

  function build(res, o) {
    o = o || {};
    if (!res || !res.hasData || !res.channels || !res.rows) return { hasData: false };
    const mixKey = MIXES[o.mix] ? o.mix : 'even', w = MIXES[mixKey];
    const ns2 = fin(o.newShare) && o.newShare >= 0 && o.newShare <= 1 ? o.newShare : null;
    const cust = o.cust || null, notes = [];
    const rows = res.channels.map((c) => {
      const r = res.rows.find((x) => x.id === c.id), s = cust && cust[c.id] ? cust[c.id] : null;
      const cs = s ? { opp: s.orders / s.patientMonths, ns: s.newPatients / s.patientMonths, reliable: s.reliable } : null;
      const b = baseOf(c, cs);
      const gm = b.revenue > 0 ? r.meta / b.revenue : null, gp = b.revenue > 0 ? r.proj / b.revenue : null;
      const P = scenario(b, gp, w, cs, ns2), M = scenario(b, gm, w, cs, ns2);
      return { id: c.id, label: c.label, base: b, proj: P, meta: M, cs };
    });
    // total digital: suma de canales; CR y ticket se recalculan sobre las sumas. Solo si todos los canales con venta traen pedidos en la base.
    const complete = rows.every((r) => !(r.base.revenue > 0) || r.base.orders > 0);
    const sum = (k, sc) => { const v = rows.map((r) => r[sc][k]); return v.some((x) => fin(x)) ? v.reduce((a, x) => a + (fin(x) ? x : 0), 0) : null; };
    const tot = {}; ['base', 'proj', 'meta'].forEach((sc) => {
      const t = { revenue: sum('revenue', sc), sessions: sum('sessions', sc), orders: sum('orders', sc), newPatients: sum('newPatients', sc), recPatients: sum('recPatients', sc) };
      // CR y ticket del total: solo con los canales que tienen sesiones / pedidos
      const withS = rows.filter((r) => fin(r[sc].sessions) && fin(r[sc].orders)), ordS = withS.reduce((a, r) => a + r[sc].orders, 0), sesS = withS.reduce((a, r) => a + r[sc].sessions, 0);
      t.cr = sesS > 0 ? ordS / sesS : null; t.aov = fin(t.orders) && t.orders > 0 && fin(t.revenue) ? t.revenue / t.orders : null;
      if (!complete) ['sessions', 'orders', 'cr', 'aov', 'newPatients', 'recPatients'].forEach((k) => { t[k] = null; });   // un total que deja fuera un canal con venta no sirve
      tot[sc] = t;
    });
    const mk = (id, label, B, P, M, extra) => ({ id, label, ...extra, metrics: KEYS.map(([key, name, unit]) => {
      const base = B[key], proj = P[key], meta = M[key];
      const ok = fin(base) && fin(proj) && fin(meta);
      return { key, label: name, unit, base, proj, meta, dProj: diff(proj, base, unit), dMeta: diff(meta, base, unit), gap: ok ? (unit === 'pct' ? { abs: (meta - proj) * 100, rel: null } : { abs: meta - proj, rel: proj !== 0 ? meta / proj - 1 : null }) : { abs: null, rel: null }, available: ok };
    }) });
    const out = rows.map((r) => mk(r.id, r.label, r.base, r.proj, r.meta, { cs: r.cs }));
    const total = mk('total', 'Total digital', tot.base, tot.proj, tot.meta, {});
    rows.filter((r) => r.base.revenue > 0 && !(r.base.orders > 0)).forEach((r) => notes.push(`${r.label}: la base no trae pedidos con sesiones, así que no hay sesiones, CR, ticket, pedidos ni pacientes de ese canal; el total digital de esas filas queda vacío.`));
    if (!cust) notes.push('No hay libro de clientes cargado: las filas de pacientes quedan vacías. Cárgalo en «Carga de datos» (archivo de venta con ID de pedido e ID de cliente).');
    else {
      const miss = res.channels.filter((c) => !cust[c.id]).map((c) => c.label);
      if (miss.length) notes.push(`Sin pacientes para ${miss.join(', ')}: el libro de clientes no trae pedidos de ese canal en ${res.baseYear}.`);
      if (Object.values(cust).some((s) => s && !s.reliable)) notes.push(`«Nuevo» es poco confiable en algunos meses de ${res.baseYear}: el histórico cargado no cubre 180 días antes de esos meses, y un paciente que ya compraba pudo contarse como nuevo.`);
    }
    return { hasData: true, baseYear: res.baseYear, targetYear: res.targetYear, mix: mixKey, mixLabel: w.label, newShare: ns2, rows: out, total, notes, hasPatients: Boolean(cust) };
  }

  FP.projectionDrivers = { build, custSummary, MIXES, KEYS };
})(typeof window !== 'undefined' ? window : globalThis);
