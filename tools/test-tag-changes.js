// Etiquetas del día (evento, festivo, temporada, observaciones): si solo cambian ellas, la fila cuenta como cambiada.  node tools/test-tag-changes.js
const fs = require('fs'), vm = require('vm');
const ctx = { console, Math, Number, Object, Array, Date, JSON, Intl, String, Map, Set, RegExp, Error, isNaN };
ctx.globalThis = ctx; ctx.window = undefined; ctx.FP = {}; vm.createContext(ctx);
['js/data/data-store.js', 'js/data/replace-plan.js'].forEach((f) => vm.runInContext(fs.readFileSync(f, 'utf8'), ctx));
const DS = ctx.FP.dataStore, RP = ctx.FP.replacePlan; let bad = 0;
const t = (n, c, d) => { console.log((c ? '✔ ' : '✘ ') + n + (!c && d !== undefined ? ' — ' + JSON.stringify(d) : '')); if (!c) bad++; };
const rec = (extra = {}) => ({ key: '2026-01-01|ecommerce|actual', date: '2026-01-01', channel: 'ecommerce', dayType: 'regular', event: null, holiday: null, season: null, notes: null,
  metrics: { revenue: { value: 100, source: 'observed' }, orders: { value: 2, source: 'observed' } }, ...extra });
const a = rec(), same = rec();
t('mismos valores y mismas etiquetas: misma firma', DS.valuesSig(a) === DS.valuesSig(same));
t('cambia solo el festivo: firma distinta', DS.valuesSig(a) !== DS.valuesSig(rec({ holiday: 'Año Nuevo', dayType: 'holiday' })));
t('cambia solo la temporada: firma distinta', DS.valuesSig(a) !== DS.valuesSig(rec({ season: 'Cuesta de enero' })));
t('cambia solo el evento: firma distinta', DS.valuesSig(a) !== DS.valuesSig(rec({ event: 'Hot Sale', dayType: 'event' })));
t('cambian solo las observaciones: firma distinta', DS.valuesSig(a) !== DS.valuesSig(rec({ notes: 'falla de pasarela' })));
t('null y vacío no cuentan como etiqueta distinta', DS.valuesSig(rec({ season: null })) === DS.valuesSig(rec({ season: undefined })));
t('cambia la venta: firma distinta (como antes)', DS.valuesSig(a) !== DS.valuesSig(rec({ metrics: { revenue: { value: 101 }, orders: { value: 2 } } })));
// Reemplazo: misma venta con etiquetas nuevas ya no se declara «idéntica»
const oldS = RP.fromRecords([rec()]), newS = RP.fromRecords([rec({ season: 'Temporada de frío' })]);
const cmp = RP.compare(oldS, newS);
t('reemplazo con solo etiquetas nuevas: 1 fila cambiada, 0 iguales', cmp.changed === 1 && cmp.same === 0 && cmp.added === 0 && cmp.removed === 0, cmp);
const cmp2 = RP.compare(RP.fromRecords([rec()]), RP.fromRecords([rec()]));
t('reemplazo idéntico: 1 fila igual, 0 cambiadas', cmp2.same === 1 && cmp2.changed === 0, cmp2);
console.log(bad ? `${bad} falla(s)` : 'Todo bien'); process.exit(bad ? 1 : 0);
