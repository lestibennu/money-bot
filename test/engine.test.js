// Проверка расчётов страницы: те же суммы, что считал Telegram-бот на тех же данных.
// Запуск: node --test test/  (или node test/engine.test.js)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SHEETS = path.join(__dirname, '..', '..', 'sheets'); // выгрузка export_to_sheets_*.py
const win = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'docs', 'engine.js'), 'utf8'), { window: win });
const E = win.Engine;

// простой разбор CSV: поля в кавычках могут содержать запятые и переводы строк
function csv(text) {
  text = text.replace(/^\ufeff/, ''); // метка кодировки в начале файла: иначе первый заголовок станет «\ufeffid»
  const rows = [[]];
  let f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { f += '"'; i++; }
      else if (c === '"') q = false;
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { rows[rows.length - 1].push(f); f = ''; }
    else if (c === '\n') { rows[rows.length - 1].push(f); f = ''; rows.push([]); }
    else if (c !== '\r') f += c;
  }
  rows[rows.length - 1].push(f);
  const head = rows.shift();
  return rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] === undefined ? '' : r[i]])));
}

const load = (name) => csv(fs.readFileSync(path.join(SHEETS, name), 'utf8'));
const have = fs.existsSync(path.join(SHEETS, 'ops.csv'));
const ops = have ? load('ops.csv') : [];
const rates = have ? load('rates.csv') : [];
const plan = have ? load('plan.csv') : [];

test('курс берётся на дату, иначе последний известный до неё', () => {
  const r = [{ date: '2026-11-01', USD: '80', THB: '2.4', EUR: '90', MYR: '19' }, { date: '2026-11-10', USD: '82', THB: '2.5', EUR: '92', MYR: '19' }];
  assert.equal(E.rateOn(r, '2026-11-05').USD, 80);
  assert.equal(E.rateOn(r, '2026-11-20').THB, 2.5);
});

test('оплата за период делится по дням, в день оплаты трат нет', () => {
  const rates1 = [{ date: '2026-11-01', USD: '80', THB: '2.5', EUR: '90', MYR: '19' }];
  const { rows } = E.build([{ id: 'x', kind: 'expense', date: '2026-11-01', use_date: '2026-11-02', use_to: '2026-11-11',
    amount: '1000', cur: 'THB', account: 'нал', category: 'жильё', descr: 'аренда', mode: 'period', units: '1' }], rates1);
  const use = rows.filter((r) => r.basis === 'use');
  assert.equal(use.length, 10);
  assert.ok(Math.abs(use.reduce((s, r) => s + r.thb, 0) - 1000) < 0.01);
  assert.equal(rows.find((r) => r.basis === 'pay').date, '2026-11-01');
});

test('абонемент: трата в день занятия, по курсу дня оплаты', () => {
  const rates1 = [{ date: '2026-11-01', USD: '80', THB: '2.5', EUR: '90', MYR: '19' }];
  const { rows, prepaid } = E.build([
    { id: 'p', kind: 'expense', date: '2026-11-01', amount: '15000', cur: 'THB', account: 'нал', category: 'хобби', descr: 'вокал', mode: 'prepaid', wallet: 'вокал', units: '20' },
    { id: 'u1', kind: 'use', date: '2026-11-05', use_date: '2026-11-05', parent: 'p' },
  ], rates1);
  assert.equal(prepaid[0].left, 19);
  const use = rows.filter((r) => r.basis === 'use');
  assert.equal(use.length, 1);
  assert.ok(Math.abs(use[0].thb - 750) < 0.01);
});

test('обмен даёт только потерю против ЦБ', () => {
  const rates1 = [{ date: '2026-11-01', USD: '80', THB: '2.5', EUR: '90', MYR: '19' }];
  const { rows } = E.build([{ id: 'x', kind: 'exchange', date: '2026-11-01', amount: '80000', cur: 'RUB', amount2: '950', cur2: 'USD', account: 'Т', account2: 'V' }], rates1);
  assert.equal(rows.length, 1);
  assert.ok(Math.abs(rows[0].rub - 4000) < 1); // 80 000 ₽ это 1 000 $ по ЦБ, получили 950
});

test('светофор: до 80% зелёный, 80-100 жёлтый, больше красный', () => {
  assert.equal(E.mark(E.pct(79, 100)), '🟢');
  assert.equal(E.mark(E.pct(80, 100)), '🟡');
  assert.equal(E.mark(E.pct(101, 100)), '🔴');
});

test('еда делится на магазин, доставку и рестораны', () => {
  assert.equal(E.foodSub({ name: 'Makro' }), '🛒 Продукты');
  assert.equal(E.foodSub({ name: 'Grab (доставка еды)' }), '🛵 Доставка');
  assert.equal(E.foodSub({ name: 'еда' }), '🛒 Продукты');
  assert.equal(E.foodSub({ name: 'Subway' }), '🍽 Рестораны');
});

test('такси: поездки из описания, иначе день поровну', () => {
  const r = E.taxiSplit([{ name: 'такси Bolt, поездки: 300, 100', qty: 400, thb: 400 }]);
  assert.equal(r.sub['🚕 Рядом, до 250 ฿'], 100);
  assert.equal(r.sub['🚗 Далеко, от 250 ฿'], 300);
  assert.equal(r.rough, 0);
  const r2 = E.taxiSplit([{ name: 'такси Bolt, поездок: 2', qty: 400, thb: 400 }]);
  assert.equal(r2.rough, 400);
});

test('остаток счёта: сверка плюс записи после неё, траты обоих', { skip: !have }, () => {
  const rates1 = [{ date: '2026-11-01', USD: '80', THB: '2.5', EUR: '90', MYR: '19' }];
  const b = E.balances([
    { id: 1, kind: 'balance', date: '2026-11-01', amount: '1000', cur: 'THB', account: 'нал', author: 'К' },
    { id: 2, kind: 'expense', date: '2026-11-02', amount: '300', cur: 'THB', account: 'нал', author: 'К' },
    { id: 3, kind: 'expense', date: '2026-11-02', amount: '200', cur: 'THB', account: 'нал', author: 'А' },
    { id: 4, kind: 'topup', date: '2026-11-03', amount: '50', cur: 'THB', account: 'нал', author: 'К' },
  ], rates1, 'К');
  assert.equal(b['нал'].total, 550);
});

// Главная проверка: на выгруженных данных суммы совпадают с тем, что считал бот (сверено 05.12.2026)
test('план-факт совпадает с Telegram-ботом', { skip: !have }, () => {
  const data = E.build(ops, rates);
  const want = {
    'ноябрь': { a: '2026-11-01', b: '2026-11-30', total: 134739,
      lines: { food: 24810, fun: 13390, gifts: 14892, hobby: 17476, home: 2056, housing: 15048, massage: 1350, oneoff: 14905, psych: 2928, subs: 9994, taxi: 17888 } },
    'октябрь': { a: '2026-10-01', b: '2026-10-31', total: 224975,
      lines: { food: 42640, fun: 71741, hobby: 6693, home: 1563, housing: 3613, massage: 2630, oneoff: 64177, subs: 14117, taxi: 17802 } },
  };
  for (const [label, w] of Object.entries(want)) {
    const rep = E.report(data, w.a, w.b, 'u', plan, '2026-12-05');
    assert.ok(Math.abs(rep.total.fact - w.total) < 2, `${label}: итого ${Math.round(rep.total.fact)}, ожидали ${w.total}`);
    for (const [id, thb] of Object.entries(w.lines)) {
      const line = rep.lines.find((l) => l.id === id);
      assert.ok(line && Math.abs(line.fact - thb) < 2, `${label}, ${id}: ${line ? Math.round(line.fact) : 'нет строки'}, ожидали ${thb}`);
    }
  }
});
