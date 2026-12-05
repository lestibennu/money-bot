// Траты: все записи лежат в этой Google-таблице, отсюда же общение с Telegram.
// Считает всё страница (docs/engine.js), здесь только хранение, права, курсы ЦБ и напоминания.
// Как запустить: README.md. Проверки серверных правил: test/backend.test.js

const PROPS = () => PropertiesService.getScriptProperties();
const prop = (k) => PROPS().getProperty(k) || '';
const setProp = (k, v) => PROPS().setProperty(k, String(v));

const SCHEMA = {
  // одна строка = одна запись. kind: expense трата, use отметка занятия, exchange обмен, topup доход, balance сверка остатка
  ops: ['id', 'kind', 'date', 'use_date', 'use_to', 'amount', 'cur', 'account', 'category', 'descr', 'note',
        'mode', 'wallet', 'units', 'parent', 'amount2', 'cur2', 'account2', 'author', 'source', 'comp', 'rare', 'created', 'deleted'],
  plan: ['id', 'name', 'reasons', 'match', 'month_thb', 'noplan'],
  rates: ['date', 'USD', 'THB', 'EUR', 'MYR'],
  users: ['tg_id', 'name', 'role', 'seen'], // role: owner видит баланс и доходы, member только траты
};
const CURS = ['THB', 'RUB', 'USD', 'EUR', 'MYR'];

/* ---------- запуск ---------- */

// Запускать вручную из редактора после того, как заполнены BOT_TOKEN, API_URL, PAGE_URL
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Открой редактор из таблицы: Расширения, Apps Script, и запусти setup оттуда');
  setProp('SHEET_ID', ss.getId());
  Object.keys(SCHEMA).forEach((name) => writeRow(sheet(name), 1, SCHEMA[name]));
  if (!prop('BOT_TOKEN')) throw new Error('Нет свойства BOT_TOKEN: Настройки проекта, Свойства скрипта');
  if (!prop('JOIN_CODE')) setProp('JOIN_CODE', Utilities.getUuid().replace(/-/g, '').slice(0, 12));
  if (!prop('APP_PASSWORD')) setProp('APP_PASSWORD', String(Math.floor(Math.random() * 900000) + 100000));
  tg('deleteWebhook', {});
  tg('deleteMyCommands', {}); // список команд прошлого бота (/cats, /notify и другие) больше не нужен
  // Google иногда отвечает «ошибка сервера» на удаление триггера: один не удалился, запуск из-за этого падать не должен
  ScriptApp.getProjectTriggers().forEach((t) => {
    try {
      ScriptApp.deleteTrigger(t);
    } catch (e) {
      console.log('триггер не удалился: ' + e);
    }
  });
  const have = ScriptApp.getProjectTriggers().map((t) => t.getHandlerFunction());
  if (have.indexOf('sync') < 0) ScriptApp.newTrigger('sync').timeBased().everyMinutes(1).create();
  if (have.indexOf('daily') < 0) ScriptApp.newTrigger('daily').timeBased().atHour(21).everyDays(1).create();
  const page = prop('PAGE_URL'), api = prop('API_URL');
  if (page && api) {
    tg('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Траты', web_app: { url: page + '?api=' + encodeURIComponent(api) } } });
  }
  const me = tg('getMe', {});
  setProp('BOT_USERNAME', me.username);
  Logger.log('Готово, бот @' + me.username + '. Пароль входа: ' + prop('APP_PASSWORD') + ' (поменять: Настройки проекта, Свойства скрипта, APP_PASSWORD). ' +
    'Код для второго человека: ' + prop('JOIN_CODE') +
    (page && api ? '. Адрес для BotFather: ' + page + '?api=' + encodeURIComponent(api) : '. Нет PAGE_URL или API_URL, кнопку меню не настроил'));
}

// Раз в минуту: команды из Telegram. Раз в сутки: курсы ЦБ и напоминание внести траты
function sync() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  try {
    syncUpdates();
  } finally {
    lock.releaseLock();
  }
}

function daily() {
  fillRates();
  rows('users').forEach((u) => {
    if (u.role !== 'owner') return;
    tg('sendMessage', { chat_id: u.tg_id, text: 'Вечер: внесите траты за сегодня, если ещё не внесли. Кнопка «Траты» слева от поля ввода',
      reply_markup: { remove_keyboard: true } });
  });
}

const pageUrl = () => prop('PAGE_URL') + '?api=' + encodeURIComponent(prop('API_URL'));

/* ---------- запросы страницы ---------- */

function doGet() {
  return ContentService.createTextOutput('Траты работают');
}

const BUSY = new Error('busy');
function doPost(e) {
  const t0 = Date.now();
  let out, action = '';
  const lock = LockService.getScriptLock();
  let locked = false;
  try {
    const req = JSON.parse(e.postData.contents);
    action = req.action;
    const user = checkInit(req.initData);
    const who = whoIs(user);
    checkPass(who.id, req.pass);
    if (action !== 'state') { // чтение не встаёт в очередь: двое открывают страницу одновременно
      if (!lock.tryLock(25000)) throw BUSY;
      locked = true;
    }
    const f = ACTIONS[action];
    if (!f) throw new Error('Неизвестное действие ' + action);
    if (OWNER_ONLY.indexOf(action) >= 0 && !who.owner) throw new Error('Это может только владелец');
    out = f(req, who);
  } catch (err) {
    out = err === BUSY ? { error: 'Сервер занят, попробуйте ещё раз', busy: true } : { error: String((err && err.message) || err) };
  } finally {
    if (locked) lock.releaseLock();
    console.log(action + ': ' + (Date.now() - t0) + ' мс' + (out && out.error ? ', ошибка: ' + out.error : ''));
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function checkInit(initData) {
  if (!initData) throw new Error('Откройте страницу кнопкой «Траты» в боте');
  const params = {};
  initData.split('&').forEach((kv) => {
    const i = kv.indexOf('=');
    const dec = (s) => decodeURIComponent(s.replace(/\+/g, ' '));
    params[dec(kv.slice(0, i))] = dec(kv.slice(i + 1));
  });
  const hash = params.hash;
  delete params.hash;
  const check = Object.keys(params).sort().map((k) => k + '=' + params[k]).join('\n');
  const secret = Utilities.computeHmacSha256Signature(prop('BOT_TOKEN'), 'WebAppData');
  const sign = Utilities.computeHmacSha256Signature(Utilities.newBlob(check).getBytes(), secret);
  const hex = sign.map((b) => ('0' + (b & 255).toString(16)).slice(-2)).join('');
  if (hex !== hash) throw new Error('Подпись Telegram не сошлась');
  if (Date.now() / 1000 - Number(params.auth_date) > 86400) throw new Error('Сессия устарела, откройте страницу заново');
  return JSON.parse(params.user);
}

// Второй замок после подписи Telegram: пароль из свойств скрипта. Защищает, если чужой человек попал в телефон с открытым Telegram.
// Пять промахов подряд: десять минут паузы на этого человека, чтобы пароль нельзя было перебрать
function checkPass(id, pass) {
  const need = prop('APP_PASSWORD');
  if (!need) throw new Error('Пароль не задан: Настройки проекта, Свойства скрипта, APP_PASSWORD'); // без пароля не пускаем никого
  const cache = CacheService.getScriptCache(), key = 'p' + id, miss = Number(cache.get(key) || 0);
  if (miss >= 5) throw new Error('Слишком много попыток, подождите 10 минут');
  if (String(pass || '') === need) {
    cache.remove(key);
    return;
  }
  cache.put(key, String(miss + 1), 600);
  throw new Error('NEED_PASS');
}


// Пускаем только тех, кто есть в листе users: владелец после /start, второй человек после /join КОД
function whoIs(user) {
  const id = String(user.id), u = rows('users').find((x) => String(x.tg_id) === id);
  if (!u) throw new Error('Нет доступа. Владельцу: напишите боту /start. Второму: /join КОД');
  const name = user.first_name || u.name || id;
  if (u.name !== name || !u.seen) upsert('users', Object.assign(u, { name, seen: today() }), 'tg_id');
  return { id, name, owner: u.role === 'owner' };
}

/* ---------- действия ---------- */

const OWNER_ONLY = ['setPlan', 'saveBalance'];

const ACTIONS = {
  // Всё, что нужно странице: записи, план, курсы. Записи отдаём целиком: их тысячи, это терпимо и проще кэшировать на телефоне
  state(req, who) {
    // участнику отдаём только траты: сверки остатков и доходы это личное владельца, их не должно быть даже в данных страницы
    const ops = rows('ops').filter((o) => who.owner || ['balance', 'topup'].indexOf(o.kind) < 0);
    return { me: { id: who.id, name: who.name, owner: who.owner }, ops, plan: rows('plan'), rates: rows('rates'),
      users: rows('users').map((u) => ({ name: u.name, role: u.role })), code: who.owner ? prop('JOIN_CODE') : '' };
  },
  // Очередь с телефона: присылает пачку записей. id придумывает телефон, повтор той же записи ничего не портит
  saveOps(req, who) {
    const list = (req.ops || []).slice(0, 100);
    const have = {};
    rows('ops').forEach((o, i) => (have[o.id] = i));
    const sh = sheet('ops'), add = [];
    list.forEach((o) => {
      const rec = clean(o, who);
      if (have[rec.id] !== undefined) writeRow(sh, have[rec.id] + 2, SCHEMA.ops.map((c) => rec[c]));
      else add.push(SCHEMA.ops.map((c) => rec[c]));
    });
    if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, SCHEMA.ops.length).setValues(add);
    const need = [...new Set(list.map((o) => o.date).filter(Boolean))];
    return { ok: true, saved: list.length, rates: fillRates(need) };
  },
  setPlan(req) {
    rewrite('plan', (req.plan || []).map((l) => SCHEMA.plan.reduce((a, c) => ((a[c] = l[c] === undefined ? '' : l[c]), a), {})));
    return { ok: true, plan: rows('plan') };
  },
  saveBalance(req, who) {
    return ACTIONS.saveOps(req, who);
  },
};

// Что бы ни прислал телефон, в таблицу кладём только известные поля
function clean(o, who) {
  const rec = {};
  SCHEMA.ops.forEach((c) => (rec[c] = o[c] === undefined || o[c] === null ? '' : o[c]));
  if (!rec.id) throw new Error('У записи нет id');
  if (['expense', 'use', 'exchange', 'topup', 'balance'].indexOf(rec.kind) < 0) throw new Error('Непонятный тип записи: ' + rec.kind);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rec.date)) throw new Error('Непонятная дата: ' + rec.date);
  if (rec.kind !== 'use' && !(Number(rec.amount) > 0)) throw new Error('Сумма должна быть больше нуля');
  if (rec.cur && CURS.indexOf(rec.cur) < 0) throw new Error('Непонятная валюта: ' + rec.cur);
  if (!who.owner && ['balance', 'topup'].indexOf(rec.kind) >= 0) throw new Error('Остатки и доходы ведёт владелец');
  // числа кладём числами: строку «22.4» таблица с русской локалью читает как 22 апреля, и сумма пропадает
  ['amount', 'amount2', 'units'].forEach((c) => {
    if (rec[c] === '') return;
    rec[c] = Number(rec[c]);
    if (!isFinite(rec[c])) throw new Error('Непонятное число в колонке ' + c);
  });
  rec.author = rec.author || who.name;
  rec.source = rec.source || 'app';
  rec.created = rec.created || new Date().toISOString().slice(0, 19);
  rec.deleted = rec.deleted ? 'true' : '';
  return rec;
}

/* ---------- курсы ЦБ ---------- */

// Курс на каждый день, где есть траты. ЦБ по выходным отдаёт пятничный, это и нужно
function fillRates(need) {
  const have = {};
  rows('rates').forEach((r) => (have[r.date] = true));
  const want = (need && need.length ? need : [today()]).filter((d) => d && !have[d]).sort();
  if (!want.length) return [];
  const add = [];
  want.slice(0, 10).forEach((d) => { // за раз не больше десяти: дольше Apps Script не даёт
    const r = cbr(d);
    if (r) add.push([d, r.USD, r.THB, r.EUR, r.MYR]);
  });
  if (add.length) {
    const sh = sheet('rates');
    sh.getRange(sh.getLastRow() + 1, 1, add.length, 5).setValues(add);
  }
  return add.map((a) => ({ date: a[0], USD: a[1], THB: a[2], EUR: a[3], MYR: a[4] }));
}

function cbr(date) {
  const q = date.slice(8, 10) + '/' + date.slice(5, 7) + '/' + date.slice(0, 4);
  let xml;
  try {
    xml = UrlFetchApp.fetch('https://www.cbr.ru/scripts/XML_daily.asp?date_req=' + q).getContentText('windows-1251');
  } catch (e) {
    return null;
  }
  const one = (code) => {
    const m = xml.match(new RegExp('<CharCode>' + code + '</CharCode>[\\s\\S]*?<Nominal>(\\d+)</Nominal>[\\s\\S]*?<Value>([\\d,]+)</Value>'));
    return m ? Number(m[2].replace(',', '.')) / Number(m[1]) : '';
  };
  const eur = one('EUR');
  let myr = '';
  try { // ринггита у ЦБ нет: берём кросс через евро у ЕЦБ
    const csv = UrlFetchApp.fetch('https://data-api.ecb.europa.eu/service/data/EXR/D.MYR.EUR.SP00.A?startPeriod=' +
      addDays(date, -10) + '&endPeriod=' + date + '&format=csvdata').getContentText().trim().split('\n');
    const head = csv[0].split(','), iv = head.indexOf('OBS_VALUE');
    const last = csv[csv.length - 1].split(',');
    if (eur && last[iv]) myr = Math.round((eur / Number(last[iv])) * 100000) / 100000;
  } catch (e) { /* без ринггита: малайзийские траты посчитаются, когда курс появится */ }
  return { USD: one('USD'), THB: one('THB'), EUR: eur, MYR: myr };
}

/* ---------- Telegram ---------- */

function tg(method, payload) {
  const res = UrlFetchApp.fetch('https://api.telegram.org/bot' + prop('BOT_TOKEN') + '/' + method, {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(payload), muteHttpExceptions: true,
  });
  const j = JSON.parse(res.getContentText());
  if (!j.ok) throw new Error(method + ': ' + j.description);
  return j.result;
}

function syncUpdates() {
  const offset = Number(prop('OFFSET') || 0);
  const ups = tg('getUpdates', { offset: offset ? offset + 1 : undefined, timeout: 0, allowed_updates: ['message'] });
  ups.forEach((u) => {
    setProp('OFFSET', u.update_id);
    if (u.message && u.message.text) onMessage(u.message);
  });
}

function onMessage(m) {
  const id = String(m.from.id), text = String(m.text || '').trim(), name = m.from.first_name || id;
  const users = rows('users'), me = users.find((u) => String(u.tg_id) === id);
  const say = (t) => tg('sendMessage', { chat_id: m.chat.id, text: t, reply_markup: { remove_keyboard: true } });
  if (text === '/start') {
    if (!users.length) {
      upsert('users', { tg_id: id, name, role: 'owner', seen: today() }, 'tg_id');
      return say('Готово, вы владелец. Второму человеку дайте код: /join ' + prop('JOIN_CODE') + '. Когда он войдёт, закройте вход командой /lock');
    }
    return me ? say('Открывайте кнопкой ниже.') : tg('sendMessage', { chat_id: m.chat.id, text: 'Нет доступа. Попросите код и отправьте: /join КОД' });
  }
  if (text === '/lock' && me && me.role === 'owner') {
    setProp('JOIN_CODE', '');
    return say('Вход закрыт: по коду больше никто не войдёт. Новый код выдаст /code');
  }
  if (text === '/code' && me && me.role === 'owner') {
    setProp('JOIN_CODE', Utilities.getUuid().replace(/-/g, '').slice(0, 12));
    return say('Новый код: /join ' + prop('JOIN_CODE') + '. Когда второй человек войдёт, закройте вход: /lock');
  }
  if (text.indexOf('/join') === 0) {
    // пустой код значит, что вход закрыт: сравнение с пустой строкой не пустит никого, но проверяем явно
    if (!prop('JOIN_CODE') || text.split(/\s+/)[1] !== prop('JOIN_CODE')) return tg('sendMessage', { chat_id: m.chat.id, text: 'Неверный код.' });
    upsert('users', { tg_id: id, name, role: me ? me.role : 'member', seen: today() }, 'tg_id');
    return say('Готово, ' + name + '. Траты вносятся на странице.');
  }
  if (me) say('Траты вносятся на странице, кнопка ниже.');
}

/* ---------- таблица ---------- */

let BOOK = null;
const book = () => (BOOK = BOOK || SpreadsheetApp.openById(prop('SHEET_ID')));

function sheet(name) {
  const ss = book();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    writeRow(sh, 1, SCHEMA[name]);
  }
  return sh;
}

function writeRow(sh, r, values) {
  sh.getRange(r, 1, 1, values.length).setValues([values]);
}

function rows(name) {
  const sh = sheet(name);
  if (sh.getLastRow() < 2) return [];
  const vals = sh.getRange(2, 1, sh.getLastRow() - 1, SCHEMA[name].length).getValues();
  return vals.filter((r) => r.join('')).map((r) => SCHEMA[name].reduce((a, c, i) => ((a[c] = plain(r[i])), a), {}));
}

// Ячейка как текст без оглядки на язык таблицы: в русской 21.76 показывается «21,76», а дата «05.12.2026», расчёт видел бы ноль
let TZ = '';
function plain(v) {
  if (v instanceof Date) {
    // у таблицы пояс бывает пустым, а formatDate без пояса падает: берём пояс проекта, иначе бангкокский
    TZ = TZ || String(book().getSpreadsheetTimeZone() || '') || Session.getScriptTimeZone() || 'Asia/Bangkok';
    return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  }
  return v === null || v === undefined ? '' : String(v);
}

function upsert(name, obj, key) {
  const list = rows(name), i = list.findIndex((x) => String(x[key]) === String(obj[key]));
  const line = SCHEMA[name].map((c) => (obj[c] === undefined ? '' : obj[c]));
  const sh = sheet(name);
  if (i < 0) sh.getRange(sh.getLastRow() + 1, 1, 1, line.length).setValues([line]);
  else writeRow(sh, i + 2, line);
}

function rewrite(name, list) {
  const sh = sheet(name);
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, SCHEMA[name].length).clearContent();
  if (!list.length) return;
  sh.getRange(2, 1, list.length, SCHEMA[name].length).setValues(list.map((o) => SCHEMA[name].map((c) => (o[c] === undefined ? '' : o[c]))));
}

const today = () => Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyy-MM-dd');
const addDays = (d, n) => Utilities.formatDate(new Date(new Date(d + 'T00:00:00Z').getTime() + n * 86400000), 'UTC', 'yyyy-MM-dd');


/* ---------- выписка банка: файл CSV -> ops ---------- */

// Меню в самой таблице: «Траты», «Загрузить выписку». Открывается окно с выбором файла, который прислал Claude
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Траты').addItem('Загрузить выписку', 'importDialog').addToUi();
}

function importDialog() {
  const html = HtmlService.createHtmlOutput(`<div style="font:14px/20px sans-serif">
<p>Выберите файл выписки, который прислал Claude. Загрузка начнётся сразу, отдельной кнопки нет. Повторная загрузка ничего не задвоит</p>
<input type="file" id="f" accept=".csv,text/csv">
<p id="out" style="white-space:pre-wrap"></p>
<button id="close" hidden onclick="google.script.host.close()">Готово, закрыть</button></div>
<script>
document.getElementById('f').onchange = (e) => {
  const file = e.target.files[0], out = document.getElementById('out');
  if (!file) return;
  out.textContent = 'Загружаю…';
  const r = new FileReader();
  r.onload = () => google.script.run.withSuccessHandler((t) => { out.textContent = t; document.getElementById('close').hidden = false; })
    .withFailureHandler((err) => (out.textContent = 'Ошибка: ' + err.message)).importCsv(r.result);
  r.readAsText(file, 'utf-8');
};
</script>`).setWidth(460).setHeight(300);
  SpreadsheetApp.getUi().showModalDialog(html, 'Загрузить выписку');
}

// Что делать с каждой строкой выписки. id строки = номер операции в банке, поэтому повтор той же выписки ничего не задвоит.
// Та же дата, сумма, валюта и счёт, что у уже внесённой записи: скорее всего, это ручной ввод той же траты, не добавляем
function importPlan(have, incoming) {
  const num = (x) => Number(String(x).replace(/\s/g, '').replace(',', '.')).toFixed(2);
  const key = (o) => [o.date, num(o.amount), o.cur, o.account].join('|');
  const ids = {}, same = {};
  have.forEach((o) => {
    ids[o.id] = true;
    if (!o.deleted) same[key(o)] = o.descr || o.category;
  });
  return incoming.map((o) => (ids[o.id] ? 'уже есть' : same[key(o)] ? 'похоже на внесённое вручную: ' + same[key(o)] : 'добавить'));
}

// Сумма, которую таблица прочла как дату (22.4 стало 22 апреля): строка файла с тем же id возвращает в ячейку число.
// Номер строки берём из колонки id, а не из rows(): rows() пропускает пустые строки, и запись ушла бы не туда
function fixAmounts(have, list) {
  const sh = sheet('ops'), old = {}, row = {};
  if (sh.getLastRow() < 2) return 0;
  have.forEach((o) => (old[o.id] = o));
  sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().forEach((r, i) => (row[String(r[0])] = i + 2));
  let fixed = 0;
  list.forEach((o) => {
    ['amount', 'amount2'].forEach((c) => {
      if (!row[o.id] || !/^\d{4}-\d{2}-\d{2}$/.test((old[o.id] || {})[c] || '') || !(Number(o[c]) > 0)) return;
      // формат даты остаётся на ячейке и после записи числа, поэтому меняем и его
      sh.getRange(row[o.id], SCHEMA.ops.indexOf(c) + 1).setNumberFormat('0.00').setValue(Number(o[c]));
      fixed++;
    });
  });
  return fixed;
}

// Текст файла -> новые строки в ops. Возвращает отчёт для окна
function importCsv(text) {
  const grid = Utilities.parseCsv(String(text).replace(/^\ufeff/, ''));
  const head = (grid[0] || []).map(String);
  if (head.indexOf('id') < 0 || head.indexOf('amount') < 0) throw new Error('Это не файл выписки: нет колонок id и amount');
  const list = grid.slice(1).filter((r) => r.join('')).map((r) => head.reduce((a, h, i) => ((a[h] = r[i] === undefined ? '' : r[i]), a), {}));
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) throw new Error('Таблица занята, попробуйте через минуту');
  try {
    const have = rows('ops'), fixed = fixAmounts(have, list);
    const status = importPlan(have, list), add = [], notes = [];
    list.forEach((o, i) => {
      if (status[i] !== 'добавить') {
        if (status[i] !== 'уже есть') notes.push(o.date + ' ' + o.amount + ' ' + o.cur + ' ' + o.descr + ': ' + status[i]);
        return;
      }
      try {
        const rec = clean(o, { name: '', owner: true });
        add.push(SCHEMA.ops.map((c) => rec[c]));
      } catch (e) {
        status[i] = 'ошибка';
        notes.push(o.date + ' ' + o.descr + ': ' + e.message);
      }
    });
    const sh = sheet('ops');
    if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, SCHEMA.ops.length).setValues(add);
    fillRates([...new Set(list.map((o) => o.date).filter(Boolean))]);
    const n = (t) => status.filter((x) => x.indexOf(t) === 0).length;
    return 'Добавлено: ' + add.length + '. Уже были: ' + n('уже есть') + '. Похоже на ручной ввод: ' + n('похоже') + '. Ошибок: ' + n('ошибка') +
      (fixed ? '. Исправлено сумм, которые таблица прочла как дату: ' + fixed : '') +
      (notes.length ? '\n\nНе добавлены:\n' + notes.slice(0, 15).join('\n') : '');
  } finally {
    lock.releaseLock();
  }
}
