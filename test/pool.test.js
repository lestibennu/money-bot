// Проверки расчётов реализации, пула и плана на выдуманных данных: node --test test/
// Настоящие данные не читаем: только mock.js и записи, придуманные прямо здесь
const test = require('node:test');
const assert = require('node:assert');
global.window = {};
require('../docs/engine.js');
require('../docs/mock.js');
const E = window.Engine;

const RATES = [{ date: '2026-01-01', USD: 80, THB: 2.5, EUR: 95, MYR: 19 }];
let n = 0;
const op = (o) => Object.assign({ id: 'x' + ++n, kind: 'expense', cur: 'THB', account: 'наличные ฿', mode: 'now', units: 1, category: 'хобби', descr: 'тест' }, o);
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.01, `${msg}: ${a} != ${b}`);
const sumThb = (rows) => rows.reduce((s, r) => s + r.thb, 0);

test('абонемент с use_date не считается дважды', () => {
  const sub = op({ date: '2026-12-01', amount: 2000, mode: 'prepaid', wallet: 'вокал', units: 2, use_date: '2026-12-03' });
  const use = op({ kind: 'use', date: '2026-12-05', use_date: '2026-12-05', parent: sub.id });
  const rows = E.build([sub, use], RATES).rows;
  near(sumThb(rows.filter((r) => r.basis === 'use')), 1000, 'по реализации только одно занятие из двух');
  assert.strictEqual(rows.filter((r) => r.date === '2026-12-03').length, 0, 'на день из use_date ничего не легло');
});

test('обычная трата на другой день по-прежнему переносится', () => {
  const rows = E.build([op({ date: '2026-12-01', amount: 1500, use_date: '2026-12-08' })], RATES).rows;
  near(sumThb(rows.filter((r) => r.basis === 'use' && r.date === '2026-12-08')), 1500, 'вся сумма в день реализации');
});

test('planIn: месяц целиком, неделя и свой отрезок через дни', () => {
  assert.strictEqual(E.planIn(20000, '2026-12-01', '2026-12-31'), 20000);
  near(E.planIn(20000, '2026-11-30', '2026-12-06'), 20000 * 12 / 365.25 * 7, 'неделя');
  near(E.planIn(20000, '2026-10-18', '2026-12-06'), 20000 * 12 / 365.25 * 50, 'свой на 50 дней');
});

test('pool на придуманных записях: остаток каждой оплаты', () => {
  const T = '2026-12-06';
  const rent = op({ date: '2026-12-01', amount: 3000, category: 'жильё', mode: 'period', use_date: '2026-12-01', use_to: '2026-12-30' });
  const vocal = op({ date: '2026-11-15', amount: 15000, mode: 'prepaid', wallet: 'вокал', units: 20 });
  const uses = ['2026-11-20', '2026-11-27', '2026-12-09'].map((d) => op({ kind: 'use', date: d, use_date: d, parent: vocal.id }));
  const later = op({ date: '2026-12-02', amount: 450, mode: 'prepaid', wallet: 'спорт', units: 1 });
  const booked = op({ date: '2026-12-05', amount: 1500, use_date: '2026-12-13' });
  const paidAfter = op({ date: '2026-12-03', amount: 1200, use_date: '2026-12-01' });
  const P = E.pool(E.build([rent, vocal, ...uses, later, booked, paidAfter], RATES), T);
  const by = Object.fromEntries(P.map((x) => [x.id, x]));
  near(by[rent.id].thb, 2400, 'аренда: прожито 6 дней из 30');
  assert.strictEqual(by[rent.id].when, '2026-12-07');
  near(by[vocal.id].thb, 13500, 'вокал: отмечено 2 из 20 к T, будущая отметка не считается');
  assert.strictEqual(by[vocal.id].left, 18);
  assert.strictEqual(by[vocal.id].when, '2026-12-09');
  assert.strictEqual(by[later.id].type, 'unknown');
  near(by[later.id].thb, 450, 'дата не стоит: лежит целиком');
  near(by[booked.id].thb, 1500, 'бронь на будущее');
  assert.ok(!by[paidAfter.id], 'заплатили после занятия: в пуле нет');
  near(P.reduce((s, x) => s + x.thb, 0), 2400 + 13500 + 450 + 1500, 'итог');
  near(P.reduce((s, x) => s + x.rub, 0), (2400 + 13500 + 450 + 1500) * 2.5, 'в рублях по курсу дня оплаты');
});

test('pool на mock: итог = оплаты до T минус их доли до T', async () => {
  const st = await window.MockApi('state', { pass: '1234' });
  const data = E.build(st.ops, st.rates);
  [-30, -7, 0].forEach((k) => {
    const T = E.addDays(E.iso(new Date()), k);
    const pay = data.rows.filter((r) => r.basis === 'pay' && !r.comp && r.date <= T);
    const ids = new Set(pay.map((r) => r.op.id));
    const used = data.rows.filter((r) => r.basis === 'use' && r.date <= T && ids.has(r.op.id));
    const expect = sumThb(pay) - sumThb(used);
    near(E.pool(data, T).reduce((s, x) => s + x.thb, 0), expect, 'T = ' + T);
  });
});

test('report: pc и fx у строк, итог в трёх валютах', async () => {
  const st = await window.MockApi('state', { pass: '1234' });
  const data = E.build(st.ops, st.rates), today = E.iso(new Date());
  const [a, b] = E.monthOf(today);
  const rep = E.report(data, a, b, 'u', st.plan, today);
  rep.lines.forEach((l) => {
    assert.strictEqual(l.pc, E.pct(l.fact, l.plan), l.id);
    near(l.fx.thb, l.fact, l.id + ' fx.thb = fact');
  });
  near(rep.lines.reduce((s, l) => s + l.fx.rub, 0), rep.total.fx.rub, 'сумма строк в рублях = итог');
  assert.ok(rep.total.fx.usd > 0 && rep.total.fx.rub > rep.total.fx.thb, 'итог есть во всех валютах');
});

test('mock подобран, как в проекте: неделя еды ~115%, такси вчера ~250%', async () => {
  const st = await window.MockApi('state', { pass: '1234' });
  const data = E.build(st.ops, st.rates);
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  // прошлая неделя, а не текущая: еда в mock идёт по сегодня, и в понедельник текущая неделя была бы почти пустой
  const ws = E.addDays(E.weekStart(today, 1), -7), week = E.report(data, ws, E.addDays(ws, 6), 'u', st.plan, today);
  const food = week.lines.find((l) => l.id === 'food');
  assert.ok(food.pc >= 110 && food.pc <= 120, 'еда за неделю ' + food.pc);
  const y = E.addDays(today, -1), taxi = E.report(data, y, y, 'u', st.plan, today).lines.find((l) => l.id === 'taxi');
  assert.ok(taxi.pc >= 240 && taxi.pc <= 260, 'такси за вчера ' + taxi.pc);
});

test('отметки не добавляют деньги сверх оплаты', () => {
  const u = (ops) => sumThb(E.build(ops, RATES).rows.filter((r) => r.basis === 'use'));
  const mark = (p, d) => op({ kind: 'use', date: d, use_date: d, parent: p.id });
  const plain = op({ date: '2026-12-01', amount: 1000 });
  near(u([plain, mark(plain, '2026-12-02'), mark(plain, '2026-12-03')]), 1000, 'обычная трата с двумя отметками');
  const other = op({ date: '2026-12-01', amount: 1500, use_date: '2026-12-08' });
  near(u([other, mark(other, '2026-12-09')]), 1500, 'другой день с отметкой');
  const per = op({ date: '2026-12-01', amount: 2000, mode: 'period', use_date: '2026-12-01', use_to: '2026-12-10' });
  near(u([per, mark(per, '2026-12-05')]), 2000, 'период с отметкой');
  const sub = op({ date: '2026-12-01', amount: 2000, mode: 'prepaid', wallet: 'вокал', units: 2 });
  const b = E.build([sub, mark(sub, '2026-12-02'), mark(sub, '2026-12-03'), mark(sub, '2026-12-04')], RATES);
  near(sumThb(b.rows.filter((r) => r.basis === 'use')), 2000, 'абонемент на 2 занятия с тремя отметками');
  assert.strictEqual(b.prepaid[0].left, 0, 'лишняя отметка не уводит остаток в минус');
});

test('период с концом раньше начала не теряет деньги', () => {
  const bad = op({ date: '2026-12-01', amount: 3000, mode: 'period', use_date: '2026-12-10', use_to: '2026-12-05' });
  const data = E.build([bad], RATES);
  near(sumThb(data.rows.filter((r) => r.basis === 'use' && r.date === '2026-12-10')), 3000, 'вся сумма на первый день');
  assert.strictEqual(E.pool(data, '2027-01-01').length, 0, 'в пуле не застряла');
});

test('итог одинаково охватывает траты во всех валютах', () => {
  const plan = [{ id: 'hobby', name: 'Хобби', reasons: 'хобби', month_thb: 1000 }];
  const data = E.build([op({ date: '2026-12-02', amount: 500 }), op({ date: '2026-12-02', amount: 1000, category: 'прочее' })], RATES);
  const rep = E.report(data, '2026-12-01', '2026-12-31', 'p', plan, '2026-12-06');
  near(rep.sum.thb, 500, 'в батах только статья из плана');
  near(rep.sum.rub, 500 * 2.5, 'в рублях тот же набор трат');
});

test('курс на дату раньше первого известного: самый ранний', () => {
  const R = E.rateOn([{ date: '2026-01-10', THB: 2.3 }, { date: '2026-06-10', THB: 2.6 }], '2025-12-20');
  assert.strictEqual(R.THB, 2.3);
});

test('mock: по реализации не больше оплаты, остаток за всё время = пул на далёкую дату', async () => {
  const st = await window.MockApi('state', { pass: '1234' });
  const data = E.build(st.ops, st.rates), by = {};
  data.rows.filter((r) => r.basis && !r.comp).forEach((r) => {
    const x = (by[r.op.id] = by[r.op.id] || { p: 0, u: 0 });
    x[r.basis === 'pay' ? 'p' : 'u'] += r.thb;
  });
  Object.keys(by).forEach((id) => assert.ok(by[id].u <= by[id].p + 0.01, id + ': ' + by[id].u + ' > ' + by[id].p));
  const left = Object.values(by).reduce((s, x) => s + x.p - x.u, 0);
  near(E.pool(data, '2100-01-01').reduce((s, x) => s + x.thb, 0), left, 'Σ оплат − Σ реализаций');
});

test('доли периода склеиваются по своей оплате, даже если в id записи есть «:номер»', () => {
  // id как у записей из выписки: раньше «:номер» срезался, и все подписки с карты сливались в одну строку
  const a = op({ id: 'visa7254:101', date: '2026-12-01', amount: 300, mode: 'period', use_date: '2026-12-01', use_to: '2026-12-30' });
  const b = op({ id: 'visa7254:102', date: '2026-12-05', amount: 900, mode: 'now' });
  const parts = E.build([a, b], RATES).rows.filter((r) => r.basis !== 'pay');
  const by = {};
  parts.forEach((r) => (by[E.baseId(r.id)] = (by[E.baseId(r.id)] || 0) + r.thb));
  assert.deepStrictEqual(Object.keys(by).sort(), ['visa7254:101', 'visa7254:102']);
  near(by['visa7254:101'], 300, 'период');
  near(by['visa7254:102'], 900, 'обычная трата');
});

test('сверка задним числом: остаток и расхождение считаются по дате, а не по порядку внесения', () => {
  const b = (o) => Object.assign({ kind: 'balance', cur: 'THB', account: 'нал', author: 'К', category: 'сверка' }, o);
  const x = (o) => Object.assign({ kind: 'expense', cur: 'THB', account: 'нал', author: 'А' }, o);
  const ops = [
    b({ id: 'a1', date: '2026-12-01', amount: 1000, created: '2026-12-01T08:00' }),
    x({ id: 'a2', date: '2026-12-02', amount: 200, created: '2026-12-02T10:00' }),
    x({ id: 'a3', date: '2026-12-05', amount: 100, created: '2026-12-05T10:00' }),
    // внесена 14.12 с датой 03.12, id новее всех трат: раньше трата 05.12 из-за этого выпадала
    b({ id: 'z9', date: '2026-12-03', amount: 750, created: '2026-12-14T09:00' }),
  ];
  near(E.balances(ops, RATES, 'К')['нал'].total, 650, 'остаток сейчас');
  const c = E.checks(ops, RATES, 'К');
  assert.equal(c.length, 2);
  near(c[1].expected, 800, 'по записям к 03.12');
  near(c[1].diff, -50, 'расхождение');
  const ser = E.balanceSeries(ops, RATES, 'К', '2026-11-30', '2026-12-05')['нал'].pts;
  assert.deepStrictEqual(ser.map((v) => (v === null ? null : Math.round(v))), [null, 1000, 800, 750, 750, 650]);
});

test('динамика: сумма недель равна факту отчёта за тот же отрезок', async () => {
  const st = await window.MockApi('state', { pass: '1234' });
  const data = E.build(st.ops, st.rates);
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const [a, b] = E.monthOf(E.addDays(E.monthOf(today)[0], -1)); // прошлый месяц целиком
  for (const step of ['day', 'week', 'month']) {
    const s = E.series(data, a, b, step, 'u', st.plan), A = s[0].a, B = s[s.length - 1].b;
    near(s.reduce((t, k) => t + k.total.thb, 0), E.report(data, A, B, 'u', st.plan, today).total.fact, 'шаг ' + step);
    // неделя всегда целая, с понедельника: у текущей недели план всей недели, а не прошедших дней
    assert.equal(A, step === 'week' ? E.weekStart(a, 1) : a);
    assert.equal(B, step === 'week' ? E.addDays(E.weekStart(b, 1), 6) : b);
  }
  // по статьям, как их вносят: еда, такси, хобби
  const byCat = E.series(data, a, b, 'month', 'u', st.plan, (r) => r.reason);
  assert.ok(byCat[0].by['еда'].thb > 0);
});

test('остаток: запись с непонятной суммой не ломает счёт, а попадает в список; сверка Visa в долларах', () => {
  const ops = [
    { id: 'a1', kind: 'balance', date: '2026-12-01', amount: 100, cur: 'USD', account: 'Visa $', author: 'К', created: '1' },
    { id: 'a2', kind: 'expense', date: '2026-12-02', amount: '2026-12-05', cur: 'USD', account: 'Visa $', author: 'А', created: '2' },
    { id: 'a3', kind: 'expense', date: '2026-12-03', amount: '10,5', cur: 'USD', account: 'Visa $', author: 'А', created: '3' },
    { id: 'a4', kind: 'exchange', date: '2026-12-04', amount: 20, cur: 'USD', account: 'Visa $', account2: 'наличные ฿', author: 'К', created: '4' },
  ];
  const b = E.balances(ops, RATES, 'К')['Visa $'];
  assert.equal(b.cur, 'USD');
  near(b.total, 100 - 10.5 - 20, 'остаток без битой записи');
  assert.deepStrictEqual(b.bad.map((o) => o.id), ['a2']);
  assert.ok(E.checks(ops, RATES, 'К').every((c) => c.diff === null || isFinite(c.diff)));
  assert.equal(E.accCur('Visa $'), 'USD'); assert.equal(E.accCur('TrueMoney ฿'), 'THB');
});
