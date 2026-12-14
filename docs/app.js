// Страница трат: ввод, отчёт с планом, пул, записи, баланс. Данные хранит Apps Script в Google-таблице (apps_script/Code.gs).
// Запись не ждёт сервера: попадает в список сразу, уходит фоном из очереди, которая лежит в телефоне.
// Вид по гайдам DSGN и мини-аппу падела: заливка вместо рамок, зона нажатия 44, кегли 23/17/15/13, цвет не единственный признак.
// Без ?api= страница работает на выдуманных данных из mock.js, пароль 1234
(() => {
  'use strict';
  const E = window.Engine;
  const tg = window.Telegram && Telegram.WebApp && Telegram.WebApp.initData ? Telegram.WebApp : null;
  const API = new URLSearchParams(location.search).get('api') || '';
  // Статьи группами: цвет группы помогает запомнить, где кнопка. Зелёный и синий отданы способу оплаты
  const GROUPS = [['Каждый день', ['еда', 'такси', 'быт']], ['Для себя', ['здоровье', 'массаж', 'спорт', 'хобби', 'отдых', 'покупки']],
    ['Дом и связь', ['жильё', 'подписка', 'связь']], ['Разовое', ['подарки', 'путешествия', 'налоги', 'прочее']]];
  const PAYS = [['฿ наличные', 'THB', 'наличные ฿'], ['$ наличные', 'USD', 'наличные $'],
    ['฿ картой', 'THB', 'Visa $'], ['$ картой', 'USD', 'Visa $'], ['RM картой', 'MYR', 'Visa $'], ['₽ Т-Банк', 'RUB', 'Т-Банк ₽']];
  const kindOf = (account) => (/налич/i.test(account || '') ? 'cash' : 'plastic'); // не «card»: этот класс уже у карточек страницы
  const accTag = (account) => (account ? `<span class="acc ${kindOf(account)}">${esc(account)}</span>` : '');
  const SYM = { THB: '฿', RUB: '₽', USD: '$', EUR: '€', MYR: 'RM' };
  const CURS = [['rub', '₽', 'Рубли'], ['usd', '$', 'Доллары'], ['thb', '฿', 'Баты']];
  const CS = { thb: '฿', rub: '₽', usd: '$' };
  const MON = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  const MONTH = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
  const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
  const TABS = [['add', 'Трата'], ['income', 'Доход'], ['report', 'Отчёт'], ['list', 'Записи'], ['balance', 'Баланс']];
  const DEF_SORT = { report: { k: 'pc', dir: -1 }, drill: { k: 'date', dir: -1 }, list: { k: 'date', dir: -1 }, pool: { k: 'when', dir: 1 } };
  const SORT_NAME = { pc: 'проценту', fact: 'сумме', amt: 'сумме', name: 'названию', date: 'дате', when: 'дате' };

  const S = { me: { owner: false, name: '' }, ops: [], plan: [], rates: [], code: '',
    tab: 'add', draft: null, range: null, preset: 'month', basis: 'u', open: null, sub: null,
    edit: null, ed: null, queue: [], sort: JSON.parse(JSON.stringify(DEF_SORT)), more: { list: 60, drill: 60 },
    cur: (() => { try { return localStorage.getItem('money-cur') || 'thb'; } catch (e) { return 'thb'; } })(),
    pass: '', passHash: '', locked: true, bad: '', trying: false };
  const $app = document.getElementById('app');
  const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // тысячи узким неразрывным пробелом, дробная часть запятой, минус настоящий (гайд по числам)
  const num = (x, dec) => (Math.abs(x) < 0.5 && !dec ? '0' : (x < 0 ? '−' : '') + Math.abs(dec ? Math.round(x * 100) / 100 : Math.round(x))
    .toLocaleString('ru-RU', { maximumFractionDigits: dec ? 2 : 0 }).replace(/[\s ]/g, ' ').replace('.', ','));
  const fmt = (x) => num(x, false);
  const dm = (d) => Number(d.slice(8, 10)) + ' ' + MON[Number(d.slice(5, 7)) - 1];
  const dayName = (d) => dm(d) + ', ' + WD[new Date(d + 'T00:00:00Z').getUTCDay()];
  const todayISO = () => E.iso(new Date(Date.now() + new Date().getTimezoneOffset() * -60000));
  const uid = () => 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const money = (cur, x) => num(x, cur === 'USD' || cur === 'EUR' || cur === 'MYR') + ' ' + (SYM[cur] || cur || '');
  const daysGen = (n) => n + ' ' + (n % 10 === 1 && n % 100 !== 11 ? 'дня' : 'дней');
  const daysWord = (n) => n + ' ' + (n % 10 === 1 && n % 100 !== 11 ? 'день' : [2, 3, 4].indexOf(n % 10) >= 0 && [12, 13, 14].indexOf(n % 100) < 0 ? 'дня' : 'дней');

  /* ---------- валюта: любая сумма в ₽, $ или ฿ по курсу ЦБ на свою дату ---------- */

  const amt = (x) => fmt(x ? x[S.cur] || 0 : 0) + ' ' + CS[S.cur];
  const fromThb = (thb, date) => { const R = E.rateOn(S.rates, date || todayISO()), rub = thb * R.THB; return { thb, rub, usd: R.USD ? rub / R.USD : 0 }; };
  const fxOp = (o) => E.money(o, S.rates);
  const natKey = (cur) => ({ THB: 'thb', RUB: 'rub', USD: 'usd' }[cur] || '');
  const orig = (o) => (o.amount === '' || natKey(o.cur) === S.cur ? '' : `<div class="hint">${money(o.cur, +o.amount)}</div>`);
  const curSeg = () => `<div class="seg cur" role="group" aria-label="Валюта">${CURS.map(([k, s, l]) =>
    `<button class="${S.cur === k ? 'on' : ''}" data-cur="${k}" aria-label="${l}">${s}</button>`).join('')}</div>`;
  const head = (title) => `<div class="row head"><h2 class="grow">${title}</h2>${curSeg()}</div>`;

  /* ---------- сортировка таблиц, как в паделе: первое нажатие по убыванию, второе переворачивает ---------- */

  const FIRST_UP = ['name', 'when']; // названия и ближайшие даты естественнее сверху вниз
  function sortHead(scope, k, title, left) {
    const cur = S.sort[scope], on = cur.k === k;
    return `<th class="${on ? 'on' : ''}${left ? ' l' : ''}"><button class="h" data-sort="${scope}|${k}">${title}${on ? `<i class="ar ${cur.dir < 0 ? 'dn' : 'up'}"></i>` : ''}</button></th>`;
  }
  // пустое значение всегда внизу, строки сравниваются по алфавиту, числа как числа
  function sortRows(list, scope, val) {
    const cur = S.sort[scope];
    return list.slice().sort((x, y) => {
      const a = val(x, cur.k), b = val(y, cur.k);
      if (a === null || a === undefined || a === '') return b === null || b === undefined || b === '' ? 0 : 1;
      if (b === null || b === undefined || b === '') return -1;
      return cur.dir * (typeof a === 'string' ? a.localeCompare(b, 'ru') : a - b);
    });
  }
  const sortNote = (scope) => {
    const cur = S.sort[scope], def = DEF_SORT[scope];
    if (cur.k === def.k && cur.dir === def.dir) return '';
    return `<div class="sortnote"><span class="hint grow">Отсортировано по ${SORT_NAME[cur.k] || cur.k}</span><button class="link" data-sortreset="${scope}">Как было</button></div>`;
  };

  /* ---------- пояснения в кнопке «i» ---------- */

  const INFO = {
    basis: 'По реализации: деньги ложатся на дни, когда вы пользовались. Аренда делится по дням периода, абонемент по занятиям, бронь корта на день игры\n' +
      'По оплате: деньги в день, когда они ушли со счёта\nДата занесения: в отчёт не входит, важны только дата оплаты и дата реализации',
    bar: 'Полоса: сколько потрачено от плана выбранного периода\nЧерта: 100% плана. Месяц сравнивается с месячным планом, неделя с недельным, день с дневным, свой период с планом на столько же дней\n' +
      'Красное: перерасход сверх плана. Шкала до 150%, дальше полоса упирается в край, точное число в столбце «%»\n' +
      'Валюта: проценты считаются в батах, потому что план задан в батах. Каждая трата пересчитана по курсу ЦБ на день оплаты',
    pool: 'Пул: деньги, которые уже ушли, но ещё не прожиты. Хвост аренды после сегодняшнего дня, неотмеченные занятия абонемента, бронь на будущий день, траты без даты реализации\n' +
      'Как уменьшить: нажмите на строку и поставьте дату или отметьте занятие',
    when: 'В день оплаты: трата целиком в тот же день\nДругой день: оплатили сейчас, пользуемся в другой день, например бронь корта на субботу\n' +
      'Период: сумма делится поровну на каждый день, например аренда на месяц или линзы на 2 месяца\nАбонемент: оплатили несколько занятий, каждое отмеченное занятие забирает свою долю',
    plan: 'План: сумма в батах на месяц\nНеделя и день: считаются из месяца, месяц × 12 / 365 × число дней\nИзменили план: прошлые месяцы в отчёте тоже пересчитаются, сервер хранит одну сумму на статью',
  };
  const info = (k) => `<button class="i" data-info="${k}" aria-label="Пояснение">i</button>`;
  function showInfo(text) {
    const el = Object.assign(document.createElement('div'), { className: 'sheet' });
    el.style.zIndex = 12;
    el.innerHTML = `<div class="gloss">${text.split('\n').map((l) => {
      const m = l.match(/^([^:]{1,24}): (.+)$/);
      return m ? `<p><b>${esc(m[1])}</b>${esc(m[2][0].toUpperCase() + m[2].slice(1))}</p>` : `<p>${esc(l)}</p>`;
    }).join('')}<button class="btn wide" style="margin-top:8px">Понятно</button></div>`;
    el.onclick = (e) => { if (e.target === el || e.target.tagName === 'BUTTON') el.remove(); };
    document.body.appendChild(el);
  }

  /* ---------- память телефона и сервер ---------- */

  const KEY = 'money-cache';
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ ops: S.ops, plan: S.plan, rates: S.rates, queue: S.queue, me: S.me, passHash: S.passHash })); } catch (e) { /* без хранилища просто не кэшируем */ } };
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { return null; } };

  async function api(action, data) {
    if (!API) return window.MockApi(action, JSON.parse(JSON.stringify(Object.assign({ pass: S.pass }, data || {}))));
    const body = JSON.stringify(Object.assign({ action, pass: S.pass, initData: tg ? tg.initData : '' }, data));
    let res;
    try {
      res = await fetch(API, { method: 'POST', body });
    } catch (e) {
      throw Object.assign(new Error('Нет связи с сервером'), { offline: true });
    }
    const j = await res.json();
    if (j.error) throw Object.assign(new Error(j.error), { busy: !!j.busy });
    return j;
  }

  let flushing = false;
  function enqueue(op) {
    S.queue = S.queue.filter((o) => o.id !== op.id).concat([op]);
    save();
    flush();
  }
  async function flush() {
    if (flushing || !S.queue.length) return;
    flushing = true;
    try {
      const batch = S.queue.slice(0, 50);
      const res = await api('saveOps', { ops: batch });
      if (res.rates && res.rates.length) mergeRates(res.rates); // новые курсы ЦБ под даты свежих записей
      const ids = batch.map((o) => o.id);
      S.queue = S.queue.filter((o) => ids.indexOf(o.id) < 0);
      save();
      paintTabs();
      if (S.queue.length) setTimeout(flush, 300);
    } catch (e) {
      setTimeout(flush, 15000);
    } finally {
      flushing = false;
    }
  }
  function mergeRates(list) {
    const by = {};
    S.rates.concat(list).forEach((r) => (by[r.date] = r));
    S.rates = Object.keys(by).sort().map((d) => by[d]);
  }

  let toastTimer;
  function toast(msg, err) {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.className = err ? 'err' : '';
    t.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.style.display = 'none'), err ? 6000 : 2000);
  }

  function putOp(op) {
    const i = S.ops.findIndex((o) => o.id === op.id);
    if (i < 0) S.ops.push(op); else S.ops[i] = op;
    enqueue(op);
    paint();
  }

  // Пока пароль не введён, приложения не видно: только падающие деньги и поле
  function lockView() {
    const signs = ['฿', '₽', '$', '€', '฿', '₽', '$', '฿', '₽', '$', '€', '฿'];
    const rain = signs.map((c, i) => `<span style="left:${(i * 8.5 + 3) % 97}%;animation-duration:${(6 + (i % 5) * 1.6).toFixed(1)}s;
      animation-delay:${(i * 0.7).toFixed(1)}s;font-size:${22 + (i % 4) * 7}px">${c}</span>`).join('');
    document.getElementById('tabs').hidden = true;
    $app.innerHTML = `<div class="lock${S.bad ? ' bad' : ''}"><div class="rain">${rain}</div>
      <div class="form">
        <h2 style="margin-bottom:4px">Траты</h2>
        <div class="hint">Введите пароль, чтобы открыть</div>
        <input id="pass" type="password" autocomplete="off" placeholder="••••••" style="margin-top:16px" aria-label="Пароль" value="${esc(S.pass)}">
        <div class="err">${esc(S.bad)}</div>
        <button class="btn main wide" id="pass-go" style="margin-top:4px"${S.trying ? ' disabled' : ''}>${S.trying ? 'Проверяю пароль…' : 'Войти'}</button>
      </div></div>`;
    const el = document.getElementById('pass');
    if (el) el.focus();
  }

  function paintTabs() {
    if (S.locked) return;
    const tabs = TABS.filter((t) => t[0] !== 'balance' || S.me.owner);
    const el = document.getElementById('tabs');
    el.hidden = false;
    el.innerHTML = tabs.map(([k, nm]) => `<button data-tab="${k}" class="${S.tab === k ? 'on' : ''}">${nm}${
      k === 'add' && S.queue.length ? ` <span class="queue">${S.queue.length}</span>` : ''}</button>`).join('');
  }

  function paint() {
    if (S.locked) return lockView();
    const sh = document.querySelector('#sheet > div'), top = sh ? sh.scrollTop : 0; // лист правки не должен прыгать наверх после нажатия
    paintTabs();
    $app.innerHTML = VIEW[S.tab](E.build(S.ops, S.rates)) + (S.edit ? sheetFor(S.edit) : '');
    const sh2 = document.querySelector('#sheet > div');
    if (sh2) sh2.scrollTop = top;
  }

  const VIEW = {};

  /* ---------- когда пользуемся: один блок на форму и на правку ---------- */

  const WHEN = [['now', 'В день оплаты'], ['day', 'Другой день'], ['period', 'Период'], ['sub', 'Абонемент']];
  const SPANS = [['w', 'Неделя'], ['1', 'Месяц'], ['2', '2 месяца'], ['3', '3 месяца'], ['6', 'Полгода'], ['12', 'Год']];
  const CAT_WHEN = { 'жильё': 'period', 'подписка': 'period', 'связь': 'period', 'хобби': 'day', 'спорт': 'day' };
  const addMonths = (s, m) => {
    const d = new Date(s + 'T00:00:00Z'), day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + m);
    d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
    return E.iso(d);
  };
  const spanEnd = (from, k) => E.addDays(k === 'w' ? E.addDays(from, 7) : addMonths(from, +k), -1);
  const defaultWhen = (cat, date) => (CAT_WHEN[cat] === 'period' ? { mode: 'period', from: date, to: spanEnd(date, '1') }
    : CAT_WHEN[cat] === 'day' ? { mode: 'day', day: '' } : { mode: 'now' });

  function whenBlock(sc, w, o) {
    const on = (x) => (x ? 'on' : ''), tick = (x) => (x ? '✓ ' : '');
    let more = '';
    if (w.mode === 'day') {
      const tmr = E.addDays(todayISO(), 1);
      more = `<label>День, можно прошлый или будущий</label><input type="date" id="${sc}-wday" value="${w.unknown ? '' : esc(w.day || '')}" aria-label="День реализации">
        <div class="pick two" style="margin-top:8px"><button class="btn ${on(!w.unknown && w.day === tmr)}" data-wday="${sc}">Завтра</button>
          <button class="btn ${on(w.unknown)}" data-wunk="${sc}">${tick(w.unknown)}Пока не знаю</button></div>
        ${w.unknown ? '<div class="hint" style="margin-top:8px">Трата полежит в пуле «Оплачено, ещё не использовано». День поставите потом, нажав на запись</div>' : ''}`;
    } else if (w.mode === 'period') {
      const n = w.from && w.to && w.to >= w.from ? E.days(w.from, w.to) : 0, a = +o.amount || 0;
      more = `<div class="grid2"><div><label>С</label><input type="date" id="${sc}-wfrom" value="${esc(w.from || '')}"></div>
          <div><label>По</label><input type="date" id="${sc}-wto" value="${esc(w.to || '')}"></div></div>
        <div class="pick" style="margin-top:8px">${SPANS.map(([k, t]) => `<button class="btn ${on(w.from && w.to === spanEnd(w.from, k))}" data-wspan="${sc}|${k}">${t}</button>`).join('')}</div>
        <div class="hint" style="margin-top:8px">${n ? daysWord(n) + (a > 0 ? ', по ' + money(o.cur, a / n) + ' в день' : '') : 'Выберите начало и конец'}</div>`;
    } else if (w.mode === 'sub') {
      const u = +w.units || 0, a = +o.amount || 0;
      more = `<label>Сколько занятий</label><div class="pick">${[4, 5, 8, 10, 12, 20].map((n) => `<button class="btn ${on(u === n)}" data-wunits="${sc}|${n}">${n}</button>`).join('')}</div>
        <label>К чему абонемент</label><input id="${sc}-wallet" value="${esc(w.wallet || '')}" placeholder="вокал">
        <div class="hint" style="margin-top:8px">${u > 1 && a > 0 ? 'По ' + money(o.cur, a / u) + ' за занятие. ' : ''}Занятия отмечаются потом: нажмите на запись</div>`;
    }
    return `<div class="pick two">${WHEN.map(([k, t]) => `<button class="btn ${on(w.mode === k)}" data-when="${sc}|${k}">${tick(w.mode === k)}${t}</button>`).join('')}</div>${more}`;
  }

  // Поля записи под выбранный режим. Сервер их не проверяет и не меняется: всё это уже есть в листе ops
  function applyWhen(o, w) {
    Object.assign(o, { mode: 'now', use_date: '', use_to: '', wallet: '', units: 1 });
    if (w.mode === 'day' && w.unknown) Object.assign(o, { mode: 'prepaid', wallet: o.category || 'прочее' });
    else if (w.mode === 'day') o.use_date = w.day === o.date ? '' : w.day;
    else if (w.mode === 'period') Object.assign(o, { mode: 'period', use_date: w.from, use_to: w.to });
    else if (w.mode === 'sub') Object.assign(o, { mode: 'prepaid', wallet: w.wallet || o.descr || o.category, units: +w.units });
    return o;
  }
  function whenError(w) {
    if (w.mode === 'day' && !w.unknown && !w.day) return 'Выберите день или «Пока не знаю»';
    if (w.mode === 'period') {
      if (!w.from || !w.to) return 'Выберите начало и конец периода';
      if (w.to < w.from) return 'Конец периода раньше начала';
      if (E.days(w.from, w.to) > 400) return 'Слишком длинный период, проверьте год';
    }
    if (w.mode === 'sub' && !(+w.units > 1)) return 'Сколько занятий в абонементе?';
    return '';
  }
  const usesOf = (id) => S.ops.filter((x) => x.kind === 'use' && !x.deleted && x.parent === id).sort((a, b) => ((a.use_date || a.date) < (b.use_date || b.date) ? -1 : 1));
  function whenOf(o) {
    if (o.mode === 'period') return { mode: 'period', from: o.use_date || o.date, to: o.use_to || o.use_date || o.date };
    if (o.mode === 'prepaid' || o.wallet) {
      if (+o.units > 1) return { mode: 'sub', units: +o.units, wallet: o.wallet };
      const u = usesOf(o.id)[0];
      return u ? { mode: 'day', day: u.use_date || u.date, viaUse: u.id } : { mode: 'day', unknown: true };
    }
    return o.use_date && o.use_date !== o.date ? { mode: 'day', day: o.use_date } : { mode: 'now' };
  }
  // Короткая метка реализации для списков: «→ 13 дек», «1 дек – 30 янв», «3 из 20 занятий»
  function whenTag(o) {
    if (o.kind !== 'expense') return '';
    const w = whenOf(o);
    let t = '';
    if (w.mode === 'period') t = dm(w.from) + ' – ' + dm(w.to);
    else if (w.mode === 'sub') t = usesOf(o.id).length + ' из ' + w.units + ' занятий';
    else if (w.mode === 'day') t = w.unknown ? 'дата не стоит' : '→ ' + dm(w.day);
    return t ? `<span class="when">${t}</span>` : '';
  }

  /* ---------- ввод траты и дохода ---------- */

  const draft = (kind) => ({ kind, amount: '', pay: 0, cat: 'еда', date: todayISO(), descr: '', when: { mode: 'now' }, touched: false });

  function catGrid(sel, attr) {
    return GROUPS.map(([g, cats], i) => `<div class="glabel">${g}</div><div class="pick g${i + 1}">${cats.map((c, j) =>
      `<button class="btn ${c === sel ? 'on' : ''}${cats.length % 3 === 1 && j === cats.length - 1 ? ' full' : ''}" data-${attr}="${esc(c)}">${c === sel ? '✓ ' : ''}${esc(c)}</button>`).join('')}</div>`).join('');
  }

  function form(d) {
    const quick = [[0, 'Сегодня'], [-1, 'Вчера'], [-2, 'Позавчера']], exp = d.kind === 'expense';
    return `<h2>${exp ? 'Новая трата' : 'Новый доход'}</h2>
      <div class="card">
        <input class="sum" id="amount" inputmode="decimal" placeholder="0" value="${esc(d.amount)}" aria-label="Сумма">
        <label>${exp ? 'Чем платили' : 'Куда пришли'}</label>
        <div class="pick two">${PAYS.map((p, i) => `<button class="btn ${kindOf(p[2])} ${i === d.pay ? 'on' : ''}" data-pay="${i}">${i === d.pay ? '✓ ' : ''}${esc(p[0])}</button>`).join('')}</div>
        <label>${exp ? 'Что купили' : 'Откуда деньги'}</label>
        <input id="descr" placeholder="${exp ? '7-Eleven' : 'Зарплата'}" value="${esc(d.descr)}">
      </div>
      ${exp ? `<div class="card"><h3>Статья</h3>${catGrid(d.cat, 'cat')}</div>` : ''}
      <div class="card">
        <h3>Когда оплатили</h3>
        <div class="pick">${quick.map(([n, nm]) => `<button class="btn ${d.date === E.addDays(todayISO(), n) ? 'on' : ''}" data-day="${n}">${nm}</button>`).join('')}</div>
        <input type="date" id="date" style="margin-top:8px" value="${d.date}" max="${todayISO()}" aria-label="Дата оплаты">
      </div>
      ${exp ? `<div class="card"><div class="row" style="margin-bottom:8px"><h3 class="grow" style="margin:0">Когда пользуемся</h3>${info('when')}</div>
        ${whenBlock('f', d.when, { amount: parseNum(d.amount), cur: PAYS[d.pay][1] })}</div>` : ''}
      <button class="btn main wide" id="go">${exp ? 'Записать трату' : 'Записать доход'}</button>
      <div class="hint" style="margin:8px 0 12px">Запись появляется сразу, на сервер уходит фоном. Можно вносить без сети</div>
      ${recent(d.kind)}`;
  }
  const parseNum = (s) => parseFloat(String(s).replace(',', '.').replace(/[\s  ]/g, ''));

  function recent(kind) {
    const list = S.ops.filter((o) => !o.deleted && o.kind === (kind === 'expense' ? 'expense' : 'topup')).slice(-5).reverse();
    if (!list.length) return '';
    return `<div class="card"><div class="row" style="margin-bottom:4px"><h3 class="grow" style="margin:0">Последние</h3>${curSeg()}</div>
      <table>${list.map((o) => `<tr class="tap" data-op="${esc(o.id)}"><td>${esc(o.descr || o.category)}<div class="hint">${dm(o.date)} ${whenTag(o)}</div></td>
      <td>${amt(fxOp(o))}${orig(o)}</td></tr>`).join('')}</table></div>`;
  }

  VIEW.add = () => form((S.draft = S.draft && S.draft.kind === 'expense' ? S.draft : draft('expense')));
  VIEW.income = () => form((S.draft = S.draft && S.draft.kind === 'topup' ? S.draft : draft('topup')));

  function submit() {
    const d = S.draft, amount = parseNum(d.amount), exp = d.kind === 'expense';
    if (!(amount > 0)) return toast('Напишите сумму', true);
    const bad = exp ? whenError(d.when) : '';
    if (bad) return toast(bad, true);
    const [, cur, account] = PAYS[d.pay];
    const o = { id: uid(), kind: d.kind, date: d.date, use_date: '', use_to: '', amount, cur, account,
      category: exp ? d.cat : 'пополнение', descr: d.descr || (exp ? d.cat : 'доход'),
      note: '', mode: 'now', wallet: '', units: 1, parent: '', amount2: '', cur2: '', account2: '',
      author: S.me.name, source: 'app', comp: '', rare: '', created: new Date().toISOString().slice(0, 19), deleted: '' };
    if (exp) applyWhen(o, d.when);
    S.draft = Object.assign(draft(d.kind), { pay: d.pay });
    putOp(o);
    toast(exp ? 'Трата записана' : 'Доход записан');
    if (tg && tg.HapticFeedback) tg.HapticFeedback.notificationOccurred('success');
  }

  /* ---------- отчёт ---------- */

  const range = () => (S.range = S.range || E.monthOf(todayISO()));
  function label(a, b) {
    const [ma, mb] = E.monthOf(a);
    if (ma === a && mb === b) return MONTH[Number(a.slice(5, 7)) - 1] + ' ' + a.slice(0, 4);
    return a === b ? dayName(a) : dm(a) + ' – ' + dm(b);
  }
  // Полоса: шкала 0–150%, черта 100% на двух третях ширины у всех строк, перерасход красным за чертой
  function bar(pc) {
    if (pc === null) return '';
    const blue = Math.min(pc, 100) / 1.5, red = Math.max(0, Math.min(pc, 150) - 100) / 1.5;
    return `<div class="bar" role="img" aria-label="${pc}% плана"><i style="width:${blue}%"></i>${red ? `<b style="width:${red}%"></b>` : ''}</div>`;
  }
  const pcText = (pc) => (pc === null ? '<span class="mut">–</span>' : `<span class="${pc > 100 ? 'over' : ''}">${num(pc)}%</span>`);
  const endT = (b) => (b < todayISO() ? b : todayISO()); // курс для плана и дата пула: конец периода или сегодня

  VIEW.report = (data) => {
    if (S.sub === 'pool') return poolView(data);
    if (S.sub === 'plan') return planView();
    const [a, b] = range(), rep = E.report(data, a, b, S.basis, S.plan, todayISO()), T = endT(b);
    if (S.open) return drill(rep, S.open);
    const lines = sortRows(rep.lines, 'report', (l, k) => (k === 'name' ? l.name : k === 'fact' ? l.fx[S.cur] : l.pc));
    const pool = E.pool(data, T), poolSum = pool.reduce((s, x) => ({ thb: s.thb + x.thb, rub: s.rub + x.rub, usd: s.usd + x.usd }), { thb: 0, rub: 0, usd: 0 });
    const presets = [['month', 'Месяц'], ['week', 'Неделя'], ['day', 'День'], ['custom', 'Свой']];
    const status = a > todayISO() ? 'период ещё не начался' : rep.k < rep.n ? 'прошло ' + rep.k + ' из ' + daysGen(rep.n) : daysWord(rep.n);
    return `${head('Отчёт')}
      <div class="card">
        <div class="row">
          <button class="btn" data-range="prev" aria-label="Период раньше">‹</button>
          <div class="grow" style="text-align:center"><b>${esc(label(a, b))}</b><div class="hint">${status}</div></div>
          <button class="btn" data-range="next" aria-label="Период позже">›</button>
        </div>
        <div class="seg" style="margin-top:12px">${presets.map(([k, t]) => `<button data-preset="${k}" class="${S.preset === k ? 'on' : ''}">${t}</button>`).join('')}</div>
        ${S.preset === 'custom' ? `<div class="grid2" style="margin-top:4px"><div><label>С</label><input type="date" id="r-from" value="${a}"></div>
          <div><label>По</label><input type="date" id="r-to" value="${b}"></div></div>` : ''}
        <div class="row" style="margin-top:12px"><div class="seg grow">
          <button data-basis="u" class="${S.basis === 'u' ? 'on' : ''}">По реализации</button>
          <button data-basis="p" class="${S.basis === 'p' ? 'on' : ''}">По оплате</button></div>${info('basis')}</div>
        <div class="hint" style="margin-top:8px">${S.basis === 'u' ? 'Деньги в дни, когда пользовались: аренда делится на дни, абонемент на занятия' : 'Деньги в день, когда они ушли со счёта'}</div>
      </div>
      <div class="card">
        <div class="row" style="margin-bottom:8px"><h3 class="grow" style="margin:0">Сколько от плана</h3>${info('bar')}</div>
        ${sortNote('report')}
        <div class="scale" aria-hidden="true"><span>0</span><span class="mid">100% плана</span><span class="end">150%</span></div>
        <table class="rep"><thead><tr>${sortHead('report', 'name', 'Статья', true)}${sortHead('report', 'fact', 'Факт')}${sortHead('report', 'pc', '%')}</tr></thead>
        ${lines.map((l) => `<tbody><tr class="tap" data-line="${esc(l.id)}"><td>${esc(l.name)}<div class="hint">${l.plan ? 'план ' + amt(fromThb(l.plan, T)) : 'без плана'}</div></td>
          <td>${amt(l.fx)}</td><td>${pcText(l.pc)}</td></tr>
          <tr class="tap barrow" data-line="${esc(l.id)}"><td colspan="3">${bar(l.pc)}</td></tr></tbody>`).join('')}
        <tbody><tr class="tot"><td>Итого<div class="hint">план ${amt(fromThb(rep.total.plan, T))}</div></td><td>${amt(rep.total.fx)}</td><td>${pcText(rep.total.pc)}</td></tr>
          <tr class="barrow"><td colspan="3">${bar(rep.total.pc)}</td></tr></tbody>
        </table>
      </div>
      ${pool.length ? `<button class="card linkrow" data-sub="pool"><span class="grow">Оплачено, ещё не использовано<div class="hint">на ${dm(T)}, нажмите, чтобы увидеть, что это</div></span>
        <b>${amt(poolSum)}</b><span class="chev">›</span></button>` : ''}
      ${S.me.owner ? '<button class="btn wide" data-sub="plan">Изменить план</button>' : ''}
      <div class="hint" style="margin-top:12px">Нажмите на статью, чтобы увидеть, из чего она сложилась. Потери на обмене в отчёт не входят</div>${themeHtml()}`;
  };

  // Доли одной оплаты (аренда по дням) склеиваем в одну строку, иначе в «Жилье» было бы 31 одинаковая строка
  function glue(rows) {
    const by = {};
    rows.forEach((r) => {
      const k = E.baseId(r.id), g = by[k];
      if (!g) by[k] = { key: k, op: r.op, name: String(r.name || '').replace(/^🎟\s*/u, '').replace(/ \(период\)$/, ''), use: r.basis === 'use',
        date: r.date, to: r.date, n: 1, thb: r.thb, rub: r.rub, usd: r.usd };
      else { g.n++; g.date = r.date < g.date ? r.date : g.date; g.to = r.date > g.to ? r.date : g.to; g.thb += r.thb; g.rub += r.rub; g.usd += r.usd; }
    });
    return Object.keys(by).map((k) => by[k]);
  }

  // Строки дней: тонкая черта и итог дня. Только когда список идёт по дате
  function withDays(list, byDate, cols, dateOf, rowHtml, sumOf) {
    if (!byDate) return list.map(rowHtml).join('');
    let out = '', last = '';
    list.forEach((x) => {
      const d = dateOf(x);
      if (d !== last) {
        const tot = list.filter((y) => dateOf(y) === d).reduce((s, y) => s + (sumOf(y) || 0), 0);
        out += `<tr class="day"><td colspan="${cols - 1}">${dayName(d)}</td><td>${tot ? fmt(tot) + ' ' + CS[S.cur] : ''}</td></tr>`;
        last = d;
      }
      out += rowHtml(x, true);
    });
    return out;
  }

  // Под строкой разбора: часть оплаты в этом отчёте и вся оплата, чтобы 261 ₽ из 449 ₽ не выглядели ошибкой
  function partOf(g) {
    const o = g.op || {}, whole = o.amount === '' || o.kind !== 'expense' ? '' : 'вся оплата ' + amt(fxOp(o));
    const hint = (parts) => (parts.filter(Boolean).length ? `<div class="hint">${parts.filter(Boolean).join(', ')}</div>` : '');
    if (!g.use) return '';
    if (o.mode === 'prepaid' || o.wallet) return hint(['занятие' + (+o.units > 1 ? ' из ' + o.units : ''), whole]);
    const all = o.mode === 'period' ? E.days(o.use_date || o.date, o.use_to || o.use_date || o.date) : 1;
    return hint([g.n > 1 && dm(g.date) + ' – ' + dm(g.to), g.n < all && daysWord(g.n) + ' из ' + all, g.n < all && whole]);
  }

  function drill(rep, lid) {
    const line = rep.lines.find((l) => l.id === lid) || { name: lid, fact: 0, plan: 0, pc: null, fx: { thb: 0, rub: 0, usd: 0 } };
    const of = E.lineOf(S.plan), T = endT(rep.b);
    const all = glue(rep.rows.filter((r) => of(r) === lid));
    const byDate = S.sort.drill.k === 'date';
    const list = sortRows(all, 'drill', (g, k) => (k === 'date' ? g.date : k === 'name' ? g.name : g[S.cur]));
    const shown = list.slice(0, S.more.drill);
    const { sub, rough } = E.subOf(lid, rep.rows.filter((r) => of(r) === lid));
    const k = line.fact ? line.fx[S.cur] / line.fact : 0, keys = Object.keys(sub).filter((x) => sub[x] > 0.5);
    const clean = (s) => String(s || '').replace(/^[\u{1F300}-\u{1FAFF}☀-➿]\s*/u, '');
    const running = rep.k > 0 && rep.k < rep.n && line.plan;
    const row = (g, inDay) => `<tr class="tap${inDay ? ' in' : ''}" data-op="${esc(g.op && g.op.id)}">${byDate ? '' : `<td class="mut l">${dm(g.date)}</td>`}
      <td class="l">${esc(clean(g.name))}${partOf(g)}</td>
      <td>${amt(g)}</td></tr>`;
    return `<div class="row head"><button class="btn quiet back" data-back="1">‹ К отчёту</button><span class="grow"></span>${curSeg()}</div>
      <div class="card">
        <h2 style="margin:0">${esc(line.name)}</h2>
        <div class="hint">${esc(label(rep.a, rep.b))}, ${S.basis === 'u' ? 'по реализации: у оплаты за период здесь только её дни в этом отчёте, вся сумма под строкой' : 'по оплате'}</div>
        <div class="big">${amt(line.fx)}</div>
        <div class="hint">${line.plan ? 'из ' + amt(fromThb(line.plan, T)) + ' плана, ' + num(line.pc) + '%' : 'плана нет'}</div>
        ${bar(line.pc)}
        ${running ? `<div class="hint" style="margin-top:8px">К сегодня по плану ${amt(fromThb(line.plan * rep.k / rep.n, T))}, потрачено ${amt(fromThb(line.factTo, T))}</div>` : ''}
        ${keys.length ? `<table style="margin-top:12px">${keys.map((x) => `<tr><td>${esc(clean(x))}</td><td>${fmt(sub[x] * k)} ${CS[S.cur]}</td>
          <td class="mut">${num((sub[x] / line.fact) * 100)}%</td></tr>`).join('')}</table>` : ''}
        ${rough ? `<div class="hint" style="margin-top:8px">Из них ${fmt(rough * k)} ${CS[S.cur]} поделено по средней цене поездки за день</div>` : ''}
      </div>
      <div class="card">${sortNote('drill')}<table><thead><tr>${byDate ? '' : sortHead('drill', 'date', 'Дата', true)}${byDate ? sortHead('drill', 'date', 'Дата и трата', true) : sortHead('drill', 'name', 'Трата', true)}${sortHead('drill', 'amt', 'Сумма')}</tr></thead>
        <tbody>${shown.length ? withDays(shown, byDate, byDate ? 2 : 3, (g) => g.date, row, (g) => g[S.cur]) : '<tr><td class="mut">В этом периоде трат нет</td></tr>'}</tbody></table>
        ${list.length > shown.length ? `<button class="btn wide" style="margin-top:12px" data-more="drill">Показать ещё ${Math.min(60, list.length - shown.length)} из ${list.length - shown.length}</button>` : ''}
        ${byDate ? '' : '<div class="hint" style="margin-top:8px">Нажмите «Дата», чтобы вернуть деление по дням</div>'}
      </div>
`;
  }

  function poolView(data) {
    const [, b] = range(), T = endT(b);
    const items = sortRows(E.pool(data, T), 'pool', (x, k) => (k === 'when' ? x.when || null : k === 'name' ? x.name : x[S.cur]));
    const tot = items.reduce((s, x) => ({ thb: s.thb + x.thb, rub: s.rub + x.rub, usd: s.usd + x.usd }), { thb: 0, rub: 0, usd: 0 });
    const sub = (x) => (x.type === 'period' ? `${dm(x.when)} – ${dm(x.to)}` : x.type === 'sub' ? `осталось ${x.left} из ${x.units} занятий`
      : x.type === 'unknown' ? 'дата не стоит' : x.when ? 'на ' + dm(x.when) : '');
    return `<div class="row head"><button class="btn quiet back" data-back="1">‹ К отчёту</button><span class="grow"></span>${curSeg()}</div>
      <div class="card">
        <div class="row"><h2 class="grow" style="margin:0">Оплачено, ещё не использовано</h2>${info('pool')}</div>
        <div class="hint">на ${dm(T)}</div>
        <div class="big">${amt(tot)}</div>
      </div>
      <div class="card">${sortNote('pool')}${items.length ? `<table><thead><tr>${sortHead('pool', 'name', 'Что', true)}${sortHead('pool', 'when', 'Когда')}${sortHead('pool', 'amt', 'Осталось')}</tr></thead>
        <tbody>${items.map((x) => `<tr class="tap" data-op="${esc(x.op.id)}"><td>${esc(x.name.replace(/^🎟\s*/u, ''))}<div class="hint">${sub(x)}</div></td>
          <td class="mut">${x.when ? dm(x.when) : '–'}</td><td>${amt(x)}</td></tr>`).join('')}</tbody></table>
        <div class="hint" style="margin-top:8px">Нажмите на строку, чтобы поставить дату или отметить занятие</div>` : '<div class="hint">Всё оплаченное уже использовано</div>'}</div>`;
  }

  function planView() {
    const T = todayISO(), live = S.plan.filter((l) => E.NOPLAN.indexOf(l.id) < 0);
    const total = live.reduce((s, l) => s + (+l.month_thb || 0), 0);
    return `<div class="row head"><button class="btn quiet back" data-back="1">‹ К отчёту</button><span class="grow"></span>${curSeg()}</div>
      <div class="card">
        <div class="row" style="margin-bottom:4px"><h2 class="grow" style="margin:0">План на месяц</h2>${info('plan')}</div>
        <div class="hint">Суммы в батах${S.cur === 'thb' ? '' : ', под статьёй пересчёт по курсу ЦБ на сегодня'}</div>
        <table class="plan">${live.map((l) => {
          const m = +l.month_thb || 0;
          return `<tr><td>${esc(l.name)}<div class="hint" data-planhint="${esc(l.id)}">${planHint(m, T)}</div></td>
            <td><input class="pin" data-plan="${esc(l.id)}" inputmode="decimal" value="${m || ''}" placeholder="0" aria-label="План ${esc(l.name)}, бат в месяц"></td></tr>`;
        }).join('')}
        <tr class="tot"><td>Итого в месяц</td><td id="plan-total">${fmt(total)} ฿</td></tr></table>
      </div>
      <button class="btn main wide" id="plan-save">Сохранить план</button>
      <button class="btn wide" style="margin-top:8px" data-back="1">Отмена</button>`;
  }
  const planHint = (m, T) => {
    const w = (m * 12 / 365.25) * 7, d = m * 12 / 365.25, c = (x) => amt(fromThb(x, T));
    return `неделя ${c(w)}, день ${c(d)}${S.cur === 'thb' ? '' : ', месяц ' + c(m)}`;
  };

  async function savePlan() {
    const vals = {};
    let bad = '';
    document.querySelectorAll('[data-plan]').forEach((el) => {
      const v = el.value.trim() === '' ? 0 : parseNum(el.value);
      if (!(v >= 0)) bad = 'План не может быть отрицательным или текстом';
      vals[el.dataset.plan] = Math.round(v);
    });
    if (bad) return toast(bad, true);
    // сервер переписывает лист целиком: отправляем все строки, включая комиссии без плана
    const plan = S.plan.map((l) => (vals[l.id] === undefined ? l : Object.assign({}, l, { month_thb: vals[l.id] })));
    try {
      const res = await api('setPlan', { plan });
      S.plan = res.plan || plan;
      S.sub = null;
      save();
      paint();
      toast('План сохранён');
    } catch (e) {
      toast(e.offline ? 'План сохраняется только с сетью' : e.message, true);
    }
  }

  /* ---------- записи ---------- */

  const KIND = { use: 'занятие', topup: 'доход', balance: 'сверка', exchange: 'обмен' };
  const opName = (o) => (o.kind === 'use' ? ((S.ops.find((x) => x.id === o.parent) || {}).descr || 'абонемент') + ', занятие' : o.descr || o.category);
  const opMoney = (o) => (o.kind === 'use' || o.amount === '' ? null : fxOp(o));

  VIEW.list = () => {
    const all = S.ops.filter((o) => !o.deleted && (S.me.owner || ['balance', 'topup'].indexOf(o.kind) < 0));
    if (!all.length) return `<h2>Записи</h2><div class="card"><h3>Пока пусто</h3>
      <div class="hint" style="margin-bottom:12px">Здесь появятся траты и доходы, которые вы внесёте</div>
      <button class="btn main wide" data-tab="add">Внести трату</button></div>`;
    const byDate = S.sort.list.k === 'date';
    const list = sortRows(all, 'list', (o, k) => (k === 'date' ? o.date + (o.created || '') + o.id : k === 'name' ? opName(o) : (opMoney(o) || {})[S.cur]));
    const shown = list.slice(0, S.more.list);
    const row = (o, inDay) => {
      const m = opMoney(o);
      return `<tr class="tap${inDay ? ' in' : ''}" data-op="${esc(o.id)}"><td>${esc(opName(o))}
        <div class="hint">${byDate ? '' : dm(o.date) + ', '}${esc(KIND[o.kind] || o.category)}${o.author ? ', ' + esc(o.author) : ''} ${accTag(o.account)} ${whenTag(o)}</div></td>
        <td>${m ? amt(m) + orig(o) : o.kind === 'use' ? '<span class="mut">–</span>' : money(o.cur, +o.amount)}</td></tr>`;
    };
    return `${head('Записи')}
      <div class="card">${sortNote('list')}
        <table><thead><tr>${sortHead('list', byDate ? 'date' : 'name', byDate ? 'По дням' : 'Запись', true)}${sortHead('list', 'amt', 'Сумма')}</tr></thead>
        <tbody>${withDays(shown, byDate, 2, (o) => o.date, row, (o) => (o.kind === 'expense' ? (opMoney(o) || {})[S.cur] : 0))}</tbody></table>
        ${list.length > shown.length ? `<button class="btn wide" style="margin-top:12px" data-more="list">Показать ещё ${Math.min(60, list.length - shown.length)} из ${list.length - shown.length}</button>` : ''}
        <div class="row" style="margin-top:12px"><span class="hint grow">Сортировать</span>
          <button class="link" data-sortset="list|date">По дате</button><button class="link" data-sortset="list|name">По названию</button><button class="link" data-sortset="list|amt">По сумме</button></div>
      </div>
      <div class="hint">Нажмите на запись, чтобы поправить сумму, статью, даты или удалить. В итоге дня только траты</div>`;
  };

  /* ---------- правка записи ---------- */

  function openEdit(id) {
    const o = S.ops.find((x) => x.id === id);
    if (!o) return;
    S.edit = id;
    S.ed = { amount: o.amount, date: o.date, descr: o.descr || '', note: o.note || '', cat: o.category, when: whenOf(o), sel: '', mark: todayISO(), day: o.use_date || o.date };
  }
  function readEdit() {
    if (!S.ed) return;
    const g = (id) => { const el = document.getElementById(id); return el ? el.value : null; };
    [['e-amount', 'amount'], ['e-date', 'date'], ['e-descr', 'descr'], ['e-note', 'note'], ['e-mark', 'mark'], ['e-day', 'day'], ['e-sdate', 'sdate']].forEach(([id, k]) => {
      const v = g(id);
      if (v !== null) S.ed[k] = v;
    });
    readWhen('e');
  }

  function sheetFor(id) {
    const o = S.ops.find((x) => x.id === id), e = S.ed;
    if (!o || !e) return '';
    const head = `<h3>${esc(opName(o))}</h3><div class="hint">${esc(KIND[o.kind] || o.category)}${o.author ? ', ' + esc(o.author) : ''} ${accTag(o.account)}</div>`;
    const btns = `<button class="btn main wide" id="e-save" style="margin-top:16px">Сохранить</button>
      <div class="pick two" style="margin-top:8px"><button class="btn del" id="e-del">Удалить</button><button class="btn" id="e-close">Закрыть</button></div>`;
    if (o.kind === 'use') {
      const p = S.ops.find((x) => x.id === o.parent);
      return `<div class="sheet" id="sheet"><div>${head}
        <label>День занятия</label><input type="date" id="e-day" value="${esc(e.day)}">
        ${p ? `<div class="hint" style="margin-top:8px">Забирает ${money(p.cur, +p.amount / Math.max(1, +p.units || 1))} из абонемента «${esc(p.descr)}»</div>` : ''}${btns}</div></div>`;
    }
    const conv = natKey(o.cur) === S.cur || !(+e.amount > 0) ? '' :
      `<div class="hint" style="margin-top:4px">= ${amt(E.money({ amount: parseNum(e.amount), cur: o.cur, date: e.date }, S.rates))} по курсу ЦБ на ${dm(e.date)}</div>`;
    const uses = o.kind === 'expense' ? usesOf(o.id) : [], isSub = o.kind === 'expense' && (o.mode === 'prepaid' || o.wallet) && +o.units > 1;
    let when = '';
    if (o.kind === 'expense' && isSub && uses.length) {
      const today = todayISO(), sel = uses.find((u) => u.id === e.sel);
      when = `<div class="row" style="margin:16px 0 8px"><h3 class="grow" style="margin:0">Абонемент: отмечено ${uses.length} из ${o.units}</h3>${info('when')}</div>
        <div class="pick">${uses.map((u) => { const d = u.use_date || u.date; return `<button class="btn ${u.id === e.sel ? 'on' : ''}" data-sess="${esc(u.id)}">${d <= today ? '✓ ' : ''}${dm(d)}</button>`; }).join('')}</div>
        ${sel ? `<div class="grid2" style="margin-top:8px"><input type="date" id="e-sdate" value="${esc(sel.use_date || sel.date)}" aria-label="Новый день занятия">
          <button class="btn" id="e-smove">Перенести</button></div><button class="btn del wide" id="e-sdel" style="margin-top:8px">Удалить отметку</button>` : ''}
        ${uses.length < +o.units ? `<div class="grid2" style="margin-top:12px"><input type="date" id="e-mark" value="${esc(e.mark)}" aria-label="День занятия">
          <button class="btn main" id="e-markgo">Отметить занятие</button></div>` : '<div class="hint" style="margin-top:8px">Все занятия отмечены</div>'}
        <div class="hint" style="margin-top:8px">Чтобы сменить режим, сначала удалите отметки</div>`;
    } else if (o.kind === 'expense') {
      when = `<div class="row" style="margin:16px 0 8px"><h3 class="grow" style="margin:0">Когда пользуемся</h3>${info('when')}</div>${whenBlock('e', e.when, { amount: parseNum(e.amount), cur: o.cur })}
        ${isSub && uses.length < +o.units ? `<div class="grid2" style="margin-top:12px"><input type="date" id="e-mark" value="${esc(e.mark)}" aria-label="День занятия">
          <button class="btn main" id="e-markgo">Отметить занятие</button></div>` : ''}`;
    }
    return `<div class="sheet" id="sheet"><div>${head}
      <div class="grid2" style="margin-top:12px">
        <div><label>Сумма, ${SYM[o.cur] || o.cur}</label><input id="e-amount" inputmode="decimal" value="${esc(e.amount)}"></div>
        <div><label>Дата оплаты</label><input type="date" id="e-date" value="${esc(e.date)}"></div>
      </div>${conv}
      <label>Название</label><input id="e-descr" value="${esc(e.descr)}">
      <label>Комментарий: почему сумма такая</label><input id="e-note" value="${esc(e.note)}" placeholder="минус доля брата">
      ${o.kind === 'expense' ? `<label>Статья</label>${catGrid(e.cat, 'ecat')}` : ''}
      ${when}${btns}</div></div>`;
  }

  function closeEdit() { S.edit = null; S.ed = null; }

  function saveEdit(del) {
    readEdit();
    const src = S.ops.find((x) => x.id === S.edit), o = Object.assign({}, src), e = S.ed;
    if (del) {
      o.deleted = 'true';
      usesOf(o.id).forEach((u) => putOp(Object.assign({}, u, { deleted: 'true' }))); // отметки без оплаты повисли бы в отчёте без денег
    } else if (o.kind === 'use') {
      if (!e.day) return toast('Выберите день занятия', true);
      o.date = e.day;
      o.use_date = e.day;
    } else {
      const a = parseNum(e.amount);
      if (!(a > 0)) return toast('Нужна сумма больше нуля', true);
      Object.assign(o, { amount: a, date: e.date || o.date, descr: e.descr, note: e.note });
      if (o.kind === 'expense') {
        o.category = e.cat;
        const uses = usesOf(o.id), lockedSub = (o.mode === 'prepaid' || o.wallet) && +o.units > 1 && uses.length;
        if (!lockedSub) {
          const bad = whenError(e.when);
          if (bad) return toast(bad, true);
          applyWhen(o, e.when);
          // дата стояла отметкой у брони «пока не знаю»: теперь она в самой трате, отметку убираем
          uses.forEach((u) => putOp(Object.assign({}, u, { deleted: 'true' })));
        }
      }
    }
    closeEdit();
    putOp(o);
    toast(del ? 'Запись удалена' : 'Сохранено');
  }

  function markSession() {
    readEdit();
    const p = S.ops.find((x) => x.id === S.edit), d = S.ed.mark;
    if (!d) return toast('Выберите день занятия', true);
    S.ed.mark = todayISO();
    putOp({ id: uid(), kind: 'use', date: d, use_date: d, use_to: '', amount: '', cur: p.cur, account: p.account, category: p.category,
      descr: '', note: '', mode: 'now', wallet: '', units: 1, parent: p.id, author: S.me.name, source: 'app', comp: '', rare: '',
      created: new Date().toISOString().slice(0, 19), deleted: '' });
    toast('Занятие ' + dm(d) + ' отмечено');
  }
  function moveSession(remove) {
    readEdit();
    const u = S.ops.find((x) => x.id === S.ed.sel);
    if (!u) return;
    const d = S.ed.sdate || u.use_date;
    S.ed.sel = '';
    putOp(Object.assign({}, u, remove ? { deleted: 'true' } : { date: d, use_date: d }));
    toast(remove ? 'Отметка удалена' : 'Занятие перенесено на ' + dm(d));
  }

  /* ---------- баланс ---------- */

  VIEW.balance = () => {
    const b = E.balances(S.ops, S.rates, S.me.name), today = todayISO(), R = E.rateOn(S.rates, today);
    const inCur = (x, cur) => { const rub = x * (R[cur] || 0); return { rub, thb: R.THB ? rub / R.THB : 0, usd: R.USD ? rub / R.USD : 0 }; };
    const accounts = [...new Set(PAYS.map((p) => p[2]).concat(S.ops.map((o) => o.account)).filter(Boolean))];
    const all = { thb: 0, rub: 0, usd: 0 };
    accounts.forEach((a) => { if (b[a]) { const v = inCur(b[a].total, b[a].cur); all.thb += v.thb; all.rub += v.rub; all.usd += v.usd; } });
    return `${head('Баланс')}
      <div class="card"><table>${accounts.map((a) => `<tr class="tap" data-acc="${esc(a)}"><td>${accTag(a)}
        <div class="hint">${b[a] ? 'сверено ' + dm(b[a].snap.date) + ', сейчас ' + money(b[a].cur, b[a].total) : 'нажмите, чтобы сверить'}</div></td>
        <td>${b[a] ? amt(inCur(b[a].total, b[a].cur)) : '<span class="mut">–</span>'}</td></tr>`).join('')}
        <tr class="tot"><td>Всё вместе</td><td>${amt(all)}</td></tr></table>
        <div class="hint" style="margin-top:12px">По курсу ЦБ на сегодня. Траты обоих уменьшают остаток, сверки и доходы ваши</div></div>
      ${S.balAcc ? `<div class="sheet"><div><h3>Сверить «${esc(S.balAcc)}»</h3>
        <div class="hint">Сколько сейчас на счёте. После сверки приложение считает от этой суммы</div>
        <input class="sum" id="b-amount" inputmode="decimal" placeholder="0" style="margin-top:12px">
        <button class="btn main wide" id="b-save" style="margin-top:16px">Записать остаток</button>
        <button class="btn wide" id="b-close" style="margin-top:8px">Отмена</button></div></div>` : ''}
      ${S.code ? `<div class="card hint">Код для второго человека: <b>${esc(S.code)}</b>, он отправляет боту «/join ${esc(S.code)}»</div>` : ''}`;
  };

  function saveBalance() {
    const acc = S.balAcc, cur = (PAYS.find((p) => p[2] === acc) || [, 'THB'])[1];
    const amount = parseNum(document.getElementById('b-amount').value);
    if (!(amount >= 0)) return toast('Нужно число', true);
    S.balAcc = null;
    putOp({ id: uid(), kind: 'balance', date: todayISO(), amount, cur, account: acc, category: 'сверка',
      descr: 'сверка ' + acc, note: '', mode: 'now', units: 1, author: S.me.name, source: 'app',
      created: new Date().toISOString().slice(0, 19), deleted: '' });
    toast('Остаток записан');
  }

  /* ---------- события ---------- */

  const W = (sc) => (sc === 'f' ? S.draft.when : S.ed.when);
  const baseDate = (sc) => (sc === 'f' ? S.draft.date : S.ed.date);
  function readWhen(sc) {
    const w = sc === 'f' ? S.draft && S.draft.when : S.ed && S.ed.when;
    if (!w) return;
    const g = (id) => { const el = document.getElementById(sc + '-' + id); return el ? el.value : null; };
    const day = g('wday'), from = g('wfrom'), to = g('wto'), wallet = g('wallet');
    if (day !== null && day) { w.day = day; w.unknown = false; }
    if (from !== null) w.from = from;
    if (to !== null) w.to = to;
    if (wallet !== null) w.wallet = wallet;
  }
  function readAll() { readForm(); readEdit(); }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('button, tr.tap');
    if (!b || b.closest('.gloss')) return;
    const d = b.dataset;
    if (d.setTheme) return setTheme(d.setTheme);
    if (d.info) return showInfo(INFO[d.info]);
    if (d.cur) {
      readAll();
      S.cur = d.cur;
      try { localStorage.setItem('money-cur', d.cur); } catch (x) { /* выбор живёт до закрытия */ }
      return paint();
    }
    if (d.tab) { S.tab = d.tab; S.open = null; S.sub = null; closeEdit(); scrollTo(0, 0); return paint(); }
    if (d.sort) {
      const [scope, k] = d.sort.split('|'), cur = S.sort[scope];
      S.sort[scope] = cur.k === k ? { k, dir: -cur.dir } : { k, dir: FIRST_UP.indexOf(k) >= 0 ? 1 : -1 };
      return paint();
    }
    if (d.sortset) { const [scope, k] = d.sortset.split('|'); S.sort[scope] = k === 'date' ? Object.assign({}, DEF_SORT[scope]) : { k, dir: FIRST_UP.indexOf(k) >= 0 ? 1 : -1 }; return paint(); }
    if (d.sortreset) { S.sort[d.sortreset] = Object.assign({}, DEF_SORT[d.sortreset]); return paint(); }
    if (d.more) { S.more[d.more] += 60; return paint(); }
    if (d.pay !== undefined) { readForm(); S.draft.pay = +d.pay; return paint(); }
    if (d.cat) {
      readForm();
      S.draft.cat = d.cat;
      if (!S.draft.touched) S.draft.when = defaultWhen(d.cat, S.draft.date); // умолчание по статье, пока блок не трогали руками
      return paint();
    }
    if (d.day) { readForm(); S.draft.date = E.addDays(todayISO(), +d.day); return paint(); }
    if (d.when) {
      const [sc, k] = d.when.split('|');
      readAll();
      const w = W(sc);
      w.mode = k;
      if (k === 'period' && !w.from) { w.from = baseDate(sc); w.to = spanEnd(w.from, '1'); }
      if (k === 'sub' && !w.units) w.units = 10;
      if (k === 'sub' && !w.wallet) w.wallet = sc === 'f' ? S.draft.descr : S.ed.descr;
      if (sc === 'f') S.draft.touched = true;
      return paint();
    }
    if (d.wday) { readAll(); const w = W(d.wday); w.day = E.addDays(todayISO(), 1); w.unknown = false; return paint(); }
    if (d.wunk) { readAll(); const w = W(d.wunk); w.unknown = !w.unknown; return paint(); }
    if (d.wspan) { const [sc, k] = d.wspan.split('|'); readAll(); const w = W(sc); w.from = w.from || baseDate(sc); w.to = spanEnd(w.from, k); return paint(); }
    if (d.wunits) { const [sc, n] = d.wunits.split('|'); readAll(); W(sc).units = +n; return paint(); }
    if (b.id === 'pass-go') return tryPass();
    if (b.id === 'go') { readForm(); return submit(); }
    if (d.range) {
      const [a, bb] = range(), n = E.days(a, bb);
      if (S.preset === 'month') S.range = E.monthOf(d.range === 'prev' ? E.addDays(a, -1) : E.addDays(bb, 1));
      else S.range = d.range === 'prev' ? [E.addDays(a, -n), E.addDays(bb, -n)] : [E.addDays(a, n), E.addDays(bb, n)];
      return paint();
    }
    if (d.preset) {
      const t = todayISO(), ws = E.weekStart(t, 1);
      S.preset = d.preset;
      S.range = d.preset === 'month' ? E.monthOf(t) : d.preset === 'week' ? [ws, E.addDays(ws, 6)]
        : d.preset === 'day' ? [t, t] : [E.addDays(t, -29), t]; // «Свой» начинается с последних 30 дней
      return paint();
    }
    if (d.basis) { S.basis = d.basis; return paint(); }
    if (d.line) { S.open = d.line; S.more.drill = 60; scrollTo(0, 0); return paint(); }
    if (d.sub) { S.sub = d.sub; S.open = null; scrollTo(0, 0); return paint(); }
    if (d.back) { S.open = null; S.sub = null; return paint(); }
    if (b.id === 'plan-save') return savePlan();
    if (d.acc) { S.balAcc = d.acc; return paint(); }
    if (b.id === 'b-close') { S.balAcc = null; return paint(); }
    if (b.id === 'b-save') return saveBalance();
    if (d.op) { readForm(); openEdit(d.op); return paint(); }
    if (d.ecat) { readEdit(); S.ed.cat = d.ecat; return paint(); }
    if (d.sess) { readEdit(); S.ed.sel = S.ed.sel === d.sess ? '' : d.sess; return paint(); }
    if (b.id === 'e-markgo') return markSession();
    if (b.id === 'e-smove' || b.id === 'e-sdel') return moveSession(b.id === 'e-sdel');
    if (b.id === 'e-close') { closeEdit(); return paint(); }
    if (b.id === 'e-save' || b.id === 'e-del') return saveEdit(b.id === 'e-del');
  });

  function readForm() {
    if (!S.draft) return;
    const g = (id) => { const el = document.getElementById(id); return el ? el.value : null; };
    const a = g('amount'), ds = g('descr'), dt = g('date');
    if (a !== null) S.draft.amount = a;
    if (ds !== null) S.draft.descr = ds;
    if (dt) S.draft.date = dt;
    readWhen('f');
  }
  document.addEventListener('input', (e) => {
    const id = e.target.id || '';
    if (['amount', 'descr', 'date'].indexOf(id) >= 0 || /^f-/.test(id)) readForm();
    if (/^e-/.test(id)) readEdit();
    if (e.target.dataset.plan !== undefined) { // итог плана и подписи меняются на ходу, без перерисовки поля
      let t = 0;
      document.querySelectorAll('[data-plan]').forEach((el) => {
        const v = parseNum(el.value) || 0;
        t += v;
        const h = document.querySelector(`[data-planhint="${el.dataset.plan}"]`);
        if (h && el === e.target) h.innerHTML = planHint(v, todayISO());
      });
      document.getElementById('plan-total').textContent = fmt(t) + ' ฿';
    }
  });
  // даты меняют подписи (дней в периоде, цена дня), поэтому после выбора даты перерисовываем
  document.addEventListener('change', (e) => {
    const id = e.target.id || '';
    if (id === 'r-from' || id === 'r-to') {
      const a = document.getElementById('r-from').value, b = document.getElementById('r-to').value;
      if (!a || !b) return;
      if (b < a) return toast('Конец периода раньше начала', true);
      if (E.days(a, b) > 400) return toast('Слишком длинный период', true);
      S.range = [a, b];
      return paint();
    }
    if (/^f-w|^date$/.test(id)) { readForm(); S.draft.touched = S.draft.touched || /^f-w/.test(id); return paint(); }
    if (/^e-w|^e-date$/.test(id)) { readEdit(); return paint(); }
  });

  /* ---------- тема, как в мини-аппе падела ---------- */

  // Своя тема или как в Telegram. Выбор хранится на этом телефоне
  const THEMES = [['auto', 'Telegram'], ['light', 'Светлая'], ['dark', 'Тёмная']];
  let theme = (() => { try { return localStorage.getItem('money-theme') || 'auto'; } catch (e) { return 'auto'; } })();
  const themeSeg = () => `<div class="seg theme-seg">${THEMES.map(([k, t]) => `<button class="${theme === k ? 'on' : ''}" data-set-theme="${k}">${t}</button>`).join('')}</div>`;
  // В Telegram 6.10+ тема в меню «⋮», пункт «Настройки». Где его нет, старый Telegram или браузер, карточкой внизу отчёта
  const nativeSettings = () => !!tg && tg.isVersionAtLeast('6.10');
  const themeHtml = () => (nativeSettings() ? '' : `<div class="card" style="margin-top:12px"><h3>Тема</h3>${themeSeg()}</div>`);

  function showTheme() {
    let el = document.getElementById('theme-sheet');
    if (!el) {
      el = Object.assign(document.createElement('div'), { id: 'theme-sheet', className: 'sheet' });
      el.style.zIndex = 11; // поверх экрана пароля
      document.body.appendChild(el);
    }
    el.innerHTML = `<div><h3>Тема</h3>${themeSeg()}<button class="btn wide" id="theme-ok" style="margin-top:16px">Готово</button></div>`;
    el.onclick = (e) => { if (e.target === el || e.target.id === 'theme-ok') el.remove(); };
  }

  function setTheme(k) {
    theme = k;
    try { localStorage.setItem('money-theme', k); } catch (e) { /* без хранилища выбор живёт до закрытия приложения */ }
    paintTheme();
    document.querySelectorAll('.theme-seg').forEach((x) => (x.outerHTML = themeSeg()));
  }

  // Шапку и фон Telegram красим под страницу, чтобы не было полосы другого цвета
  function paintTheme() {
    const sys = tg ? tg.colorScheme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.dataset.theme = (theme === 'auto' ? sys : theme === 'dark') ? 'dark' : 'light';
    if (!tg) return;
    const css = getComputedStyle(document.documentElement), v = (x) => css.getPropertyValue(x).trim();
    if (tg.isVersionAtLeast('6.1')) tg.setBackgroundColor(v('--page'));
    if (tg.isVersionAtLeast('6.9')) tg.setHeaderColor(v('--card'));
  }

  /* ---------- пароль и запуск ---------- */

  const hash = async (p) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('money-bot:' + p))))
    .map((b) => b.toString(16).padStart(2, '0')).join('');

  // Экран открывается только тут и только после «да» сервера. Любая другая ошибка оставляет его запертым
  async function tryPass() {
    if (S.trying) return;
    const el = document.getElementById('pass');
    const pass = el ? el.value.trim() : '';
    if (!pass) { S.bad = 'Введите пароль'; return paint(); }
    S.pass = pass;
    S.bad = '';
    S.trying = true;
    try {
      const h = await hash(pass);
      // Пароль совпал с тем, что сервер уже принял: открываем то, что и так лежит в телефоне (как без сети), а свежие
      // данные сервер отдаст только после своей проверки. Безопасность та же, ожидание 5 секунд пропадает
      if (S.passHash && S.passHash === h && S.ops.length) {
        S.locked = false;
        paint();
        boot(true).catch((e) => {
          if (e.offline) return toast('Нет связи, работаем по памяти телефона');
          if (!/NEED_PASS/.test(e.message)) return toast(e.message, true);
          Object.assign(S, { locked: true, pass: '', passHash: '', ops: [], bad: 'Пароль сменился, введите новый' }); // очередь не трогаем: уйдёт после входа
          save();
          paint();
        });
        return;
      }
      paint(); // «Проверяю пароль…» на кнопке, чтобы ожидание не выглядело зависанием
      try {
        await boot();
        S.passHash = h;
        save();
      } catch (e) {
        if (e.offline && S.passHash && S.passHash === h) { // сети нет, а пароль тот же, что сервер принял в прошлый раз
          S.locked = false;
          paint();
          return toast('Нет связи, работаем по памяти телефона');
        }
        S.pass = '';
        S.bad = /NEED_PASS/.test(e.message) ? 'Неверный пароль' : e.message;
        S.trying = false; // иначе кнопка так и осталась бы «Проверяю пароль…»
        paint();
      }
    } finally {
      S.trying = false;
    }
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'pass') tryPass(); });

  async function start() {
    paintTheme();
    if (tg) {
      tg.ready();
      tg.expand();
      tg.onEvent('themeChanged', paintTheme);
      if (nativeSettings()) {
        tg.SettingsButton.show();
        tg.SettingsButton.onClick(showTheme);
      }
    }
    const cached = load();
    if (cached) Object.assign(S, { ops: cached.ops || [], plan: cached.plan || [], rates: cached.rates || [], queue: cached.queue || [], me: cached.me || S.me, passHash: cached.passHash || '' });
    save(); // стирает пароль, который старая версия страницы запомнила в телефоне
    paint(); // только экран пароля: к серверу идём после ввода, чтобы ответ не открыл экран сам
  }

  // Берёт данные с сервера. Пароль не подошёл: ошибка NEED_PASS, экран остаётся запертым
  async function boot(quiet) {
    const st = await api('state');
    const mine = {};
    S.queue.forEach((o) => (mine[o.id] = o)); // то, что ещё не ушло, важнее серверного
    S.ops = st.ops.map((o) => mine[o.id] || o).concat(S.queue.filter((o) => !st.ops.some((x) => x.id === o.id)));
    Object.assign(S, { plan: st.plan, rates: st.rates, me: st.me, code: st.code, locked: false, bad: '' }); // сюда доходим только если сервер принял пароль
    save();
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '');
    if (!quiet || !typing) paint(); // идёт ввод: свежие данные покажет следующая перерисовка, клавиатура не закроется
    flush();
  }
  start();
})();
