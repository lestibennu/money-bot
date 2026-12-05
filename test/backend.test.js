// Проверка серверных правил из apps_script/Code.gs: что кладём в таблицу и что отбиваем.
// Apps Script в node не запускается, поэтому подставляем заглушки его сервисов. Запуск: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const sandbox = {
  PropertiesService: { getScriptProperties: () => ({ getProperty: () => '', setProperty: () => {} }) },
  SpreadsheetApp: { getActiveSpreadsheet: () => null },
  Utilities: { formatDate: () => '2026-12-05', getUuid: () => 'uuid' },
  UrlFetchApp: {}, CacheService: {}, LockService: {}, ScriptApp: {}, ContentService: {}, Logger: { log: () => {} }, console,
};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'apps_script', 'Code.gs'), 'utf8'), sandbox);
const who = { name: 'Костя', owner: true };
const ok = { id: 'a1', kind: 'expense', date: '2026-12-05', amount: 372, cur: 'THB' };

test('запись чистится до известных полей', () => {
  const r = sandbox.clean(Object.assign({ лишнее: 'ждёт' }, ok), who);
  assert.equal(r.лишнее, undefined);
  assert.equal(r.author, 'Костя');
  assert.equal(r.source, 'app');
  assert.equal(r.deleted, '');
  // колонки листа ops: const из Code.gs в песочницу не попадает, поэтому список продублирован тут
  const COLS = ['id', 'kind', 'date', 'use_date', 'use_to', 'amount', 'cur', 'account', 'category', 'descr', 'note',
    'mode', 'wallet', 'units', 'parent', 'amount2', 'cur2', 'account2', 'author', 'source', 'comp', 'rare', 'created', 'deleted'];
  assert.deepEqual(Object.keys(r).sort(), COLS.slice().sort());
});

test('без id, с чужим типом, кривой датой, нулём или чужой валютой не пускаем', () => {
  const bad = (patch, why) => assert.throws(() => sandbox.clean(Object.assign({}, ok, patch), who), undefined, why);
  bad({ id: '' }, 'без id');
  bad({ kind: 'что-то' }, 'чужой тип');
  bad({ date: '05.12.2026' }, 'кривая дата');
  bad({ amount: 0 }, 'ноль');
  bad({ amount: -5 }, 'минус');
  bad({ cur: 'GBP' }, 'чужая валюта');
});

test('отметка занятия идёт без суммы', () => {
  const r = sandbox.clean({ id: 'u1', kind: 'use', date: '2026-12-05', parent: 'a1' }, who);
  assert.equal(r.parent, 'a1');
  assert.equal(r.amount, '');
});

test('участник не может записать сверку остатка или доход', () => {
  const member = { name: 'Алёна', owner: false };
  assert.throws(() => sandbox.clean({ id: 'b1', kind: 'balance', date: '2026-12-05', amount: 100, cur: 'THB' }, member));
  assert.throws(() => sandbox.clean({ id: 't1', kind: 'topup', date: '2026-12-05', amount: 100, cur: 'THB' }, member));
  assert.ok(sandbox.clean({ id: 'e1', kind: 'expense', date: '2026-12-05', amount: 100, cur: 'THB' }, member)); // траты можно
  assert.ok(sandbox.clean({ id: 'b2', kind: 'balance', date: '2026-12-05', amount: 100, cur: 'THB' }, { name: 'Костя', owner: true }));
});

test('удаление помечает строку, а не стирает её', () => {
  assert.equal(sandbox.clean(Object.assign({}, ok, { deleted: 'true' }), who).deleted, 'true');
});

test('пароль: верный пускает, неверный и пустой нет, без пароля в свойствах не пускаем никого', () => {
  const props = { APP_PASSWORD: '482913' }, store = {};
  const box = Object.assign({}, sandbox, {
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || '', setProperty: (k, v) => (props[k] = v) }) },
    CacheService: { getScriptCache: () => ({ get: (k) => store[k] || null, put: (k, v) => (store[k] = v), remove: (k) => delete store[k] }) },
  });
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'apps_script', 'Code.gs'), 'utf8'), box);
  assert.doesNotThrow(() => box.checkPass('1', '482913'));
  assert.throws(() => box.checkPass('1', '12345678'), /NEED_PASS/);
  assert.throws(() => box.checkPass('1', ''), /NEED_PASS/);
  assert.throws(() => box.checkPass('1', undefined), /NEED_PASS/);
  for (let i = 0; i < 5; i++) assert.throws(() => box.checkPass('2', 'мимо'));
  assert.throws(() => box.checkPass('2', '482913'), /Слишком много/); // после пяти промахов даже верный ждёт 10 минут
  props.APP_PASSWORD = '';
  assert.throws(() => box.checkPass('3', ''), /Пароль не задан/);
});

test('выписка: повтор не задваивает, ручной ввод той же траты не дублирует', () => {
  const have = [
    { id: 'visa7254:111', date: '2026-12-01', amount: '452', cur: 'THB', account: 'Visa $', deleted: '' },
    { id: 'a9', date: '2026-12-02', amount: '685.0', cur: 'THB', account: 'Visa $', deleted: '', descr: 'Bolt' },
    { id: 'a10', date: '2026-12-03', amount: '100', cur: 'THB', account: 'Visa $', deleted: 'true', descr: 'удалённая' },
  ];
  const st = sandbox.importPlan(have, [
    { id: 'visa7254:111', date: '2026-12-01', amount: '452', cur: 'THB', account: 'Visa $' },
    { id: 'visa7254:222', date: '2026-12-02', amount: '685', cur: 'THB', account: 'Visa $' },
    { id: 'visa7254:333', date: '2026-12-02', amount: '685', cur: 'THB', account: 'наличные ฿' },
    { id: 'visa7254:444', date: '2026-12-03', amount: '100', cur: 'THB', account: 'Visa $' },
  ]);
  assert.deepEqual(st, ['уже есть', 'похоже на внесённое вручную: Bolt', 'добавить', 'добавить']);
});

test('ячейки читаются точкой, а не запятой русской таблицы', () => {
  assert.equal(sandbox.plain(21.76), '21.76');
  assert.equal(sandbox.plain(''), '');
  assert.equal(sandbox.plain(null), '');
});

// Песочница, похожая на настоящий Apps Script: formatDate без пояса падает, как падал у Кости 05.12
function realisticBox(sheetTz) {
  const box = Object.assign({}, sandbox, {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => 'x', setProperty: () => {} }) },
    SpreadsheetApp: { openById: () => ({ getSpreadsheetTimeZone: () => sheetTz }) },
    Session: { getScriptTimeZone: () => 'Asia/Bangkok' },
    Utilities: {
      getUuid: () => 'uuid',
      formatDate: (d, tz) => {
        if (typeof tz !== 'string' || !tz) throw new Error('Недопустимый аргумент: timezone');
        return d.toLocaleDateString('sv-SE', { timeZone: tz });
      },
      parseCsv: (t) => t.trim().split('\n').map((l) => l.split(',')), // в тестовом файле нет кавычек
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
  });
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'apps_script', 'Code.gs'), 'utf8'), box);
  return box;
}

test('дата из ячейки читается, даже когда у таблицы пустой часовой пояс', () => {
  for (const tz of [null, '', 'Asia/Bangkok']) {
    const box = realisticBox(tz);
    const d = vm.runInContext("new Date('2026-12-05T00:00:00+07:00')", box); // дата из «мира» песочницы, как ячейка в Apps Script
    assert.equal(box.plain(d), '2026-12-05', 'пояс таблицы: ' + tz);
  }
});

test('загрузка файла выписки: новое добавляется, повтор пропускается, чужой файл отбивается', () => {
  const box = realisticBox('Asia/Bangkok'), added = [];
  box.rows = () => [{ id: 'visa7254:1', date: '2026-12-01', amount: '452', cur: 'THB', account: 'Visa $', deleted: '' }];
  box.sheet = () => ({ getLastRow: () => 800, getRange: () => ({ setValues: (v) => added.push(...v), getValues: () => [['visa7254:1']] }) });
  box.fillRates = () => [];
  const csv = '﻿id,kind,date,amount,cur,account,category,descr\n' +
    'visa7254:1,expense,2026-12-01,452,THB,Visa $,еда,Grab\n' +
    'visa7254:2,expense,2026-12-02,685,THB,Visa $,такси,такси Bolt\n';
  const report = box.importCsv(csv);
  assert.match(report, /^Добавлено: 1\. Уже были: 1\./);
  assert.equal(added.length, 1);
  assert.equal(added[0][0], 'visa7254:2');
  assert.throws(() => box.importCsv('a,b\n1,2\n'), /не файл выписки/);
});

test('сумма уходит в таблицу числом: строку «22.4» русская таблица прочла бы как дату', () => {
  const r = sandbox.clean(Object.assign({}, ok, { amount: '22.4', units: '1' }), who);
  assert.strictEqual(r.amount, 22.4);
  assert.strictEqual(r.units, 1);
  assert.strictEqual(r.amount2, '');
  assert.throws(() => sandbox.clean(Object.assign({}, ok, { amount2: '2026-04-22' }), who), /Непонятное число/);
});

test('загрузка файла чинит сумму, которую таблица прочла как дату, и только её', () => {
  const box = realisticBox('Asia/Bangkok'), writes = [];
  // пустая строка в середине листа: rows() её пропускает, номер строки должен прийти из колонки id
  box.rows = () => [{ id: 'bot:95', date: '2026-11-09', amount: '2026-04-22', cur: 'USD', account: 'Visa $', deleted: '' },
    { id: 'bot:96', date: '2026-11-10', amount: '21.76', cur: 'USD', account: 'Visa $', deleted: '' }];
  box.sheet = () => ({
    getLastRow: () => 4,
    getRange: (r, c) => ({
      getValues: () => [['bot:96'], [''], ['bot:95']],
      setNumberFormat() { return this; },
      setValue: (v) => writes.push([r, c, v]),
      setValues: () => assert.fail('новых строк быть не должно'),
    }),
  });
  box.fillRates = () => [];
  const report = box.importCsv('id,kind,date,amount,cur,account\nbot:95,expense,2026-11-09,22.4,USD,Visa $\nbot:96,expense,2026-11-10,21.76,USD,Visa $\n');
  assert.deepEqual(writes, [[4, 6, 22.4]]); // строка 4 листа (по rows() вышла бы 2), колонка amount
  assert.match(report, /^Добавлено: 0\. Уже были: 2\..*Исправлено сумм, которые таблица прочла как дату: 1/);
});
