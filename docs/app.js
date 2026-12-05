// Страница трат: ввод, план-факт, записи, баланс. Данные хранит Apps Script в Google-таблице (apps_script/Code.gs).
// Запись не ждёт сервера: попадает в список сразу, уходит фоном из очереди, которая лежит в телефоне.
// Вид по гайдам DSGN: заливка вместо рамок, зона нажатия 44, кегли 23/17/15/13, цвет не единственный признак, без эмодзи в подписях.
// Без ?api= страница работает на выдуманных данных из mock.js
(() => {
  'use strict';
  const E = window.Engine;
  const tg = window.Telegram && Telegram.WebApp && Telegram.WebApp.initData ? Telegram.WebApp : null;
  const API = new URLSearchParams(location.search).get('api') || '';
  const CATS = ['еда', 'такси', 'быт', 'здоровье', 'массаж', 'покупки', 'подарки', 'отдых', 'спорт', 'хобби', 'жильё', 'подписка', 'связь', 'путешествия', 'налоги', 'прочее'];
  const PAYS = [['฿ наличные', 'THB', 'наличные ฿'], ['$ наличные', 'USD', 'наличные $'],
    ['฿ картой', 'THB', 'Visa $'], ['$ картой', 'USD', 'Visa $'], ['RM картой', 'MYR', 'Visa $'], ['₽ Т-Банк', 'RUB', 'Т-Банк ₽']];
  const kindOf = (account) => (/налич/i.test(account || '') ? 'cash' : 'plastic'); // не «card»: этот класс уже у карточек страницы
  const ICON = { cash: '💵', plastic: '💳' };
  const accTag = (account) => (account ? `<span class="acc ${kindOf(account)}">${ICON[kindOf(account)]}&nbsp;${esc(account)}</span>` : '');
  const SYM = { THB: '฿', RUB: '₽', USD: '$', EUR: '€', MYR: 'RM' };
  const MON = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  const MONTH = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
  const TABS = [['add', 'Трата'], ['income', 'Доход'], ['report', 'Отчёт'], ['list', 'Записи'], ['balance', 'Баланс']];

  const S = { me: { owner: false, name: '' }, ops: [], plan: [], rates: [], code: '',
    tab: 'add', draft: null, range: null, basis: 'u', open: null, hidden: { lines: [], rows: [] }, edit: null, queue: [],
    pass: '', passHash: '', locked: true, bad: '', trying: false };
  const $app = document.getElementById('app');
  const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // тысячи узким неразрывным пробелом, дробная часть запятой, минус настоящий (гайд по числам)
  const num = (x, dec) => (Math.abs(x) < 0.5 && !dec ? '0' : (x < 0 ? '−' : '') + Math.abs(dec ? Math.round(x * 100) / 100 : Math.round(x))
    .toLocaleString('ru-RU', { maximumFractionDigits: dec ? 2 : 0 }).replace(/[\s ]/g, ' ').replace('.', ','));
  const fmt = (x) => num(x, false);
  const dm = (d) => Number(d.slice(8, 10)) + ' ' + MON[Number(d.slice(5, 7)) - 1];
  const todayISO = () => E.iso(new Date(Date.now() + new Date().getTimezoneOffset() * -60000));
  const uid = () => 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const money = (cur, x) => fmt(x) + ' ' + (SYM[cur] || cur || '');

  /* ---------- память телефона: страница открывается сразу и работает без сети ---------- */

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
    const j = await res.json(); // вместо JSON пришла страница Google: это ошибка сервера, не «нет сети»
    if (j.error) throw Object.assign(new Error(j.error), { busy: !!j.busy });
    return j;
  }

  // Очередь: запись уже на экране, сюда попадает её копия и уходит на сервер, когда получится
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
      await api('saveOps', { ops: batch });
      const ids = batch.map((o) => o.id);
      S.queue = S.queue.filter((o) => ids.indexOf(o.id) < 0);
      save();
      paintTabs();
      if (S.queue.length) setTimeout(flush, 300);
    } catch (e) {
      setTimeout(flush, 15000); // нет сети или сервер занят: повторим позже, запись уже у человека на экране
    } finally {
      flushing = false;
    }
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
        <input id="pass" type="password" autocomplete="off" placeholder="••••••" style="margin-top:16px" aria-label="Пароль">
        <div class="err">${esc(S.bad)}</div>
        <button class="btn main wide" id="pass-go" style="margin-top:4px">Войти</button>
      </div></div>`;
    const el = document.getElementById('pass');
    if (el) el.focus();
  }

  function paintTabs() {
    if (S.locked) return;
    const tabs = TABS.filter((t) => t[0] !== 'balance' || S.me.owner);
    const head = document.getElementById('tabs');
    head.hidden = false;
    head.innerHTML = tabs.map(([k, nm]) => `<button data-tab="${k}" class="${S.tab === k ? 'on' : ''}">${nm}${
      k === 'add' && S.queue.length ? ` <span class="queue">${S.queue.length}</span>` : ''}</button>`).join('');
  }

  function paint() {
    if (S.locked) return lockView();
    paintTabs();
    $app.innerHTML = VIEW[S.tab](E.build(S.ops, S.rates)) + (S.edit ? sheetFor(S.edit) : '');
  }

  const VIEW = {};

  /* ---------- ввод траты и дохода ---------- */

  const draft = (kind) => ({ kind, amount: '', pay: 0, cat: 'еда', date: todayISO(), descr: '' });

  function form(d) {
    const quick = [[0, 'Сегодня'], [-1, 'Вчера'], [-2, 'Позавчера']];
    return `<h2>${d.kind === 'expense' ? 'Новая трата' : 'Новый доход'}</h2>
      <div class="card">
        <input class="sum" id="amount" inputmode="decimal" placeholder="0" value="${esc(d.amount)}" aria-label="Сумма">
        <label>Чем платили</label>
        <div class="chips">${PAYS.map((p, i) => `<button class="btn ${kindOf(p[2])} ${i === d.pay ? 'on' : ''}" data-pay="${i}"><span aria-hidden="true">${ICON[kindOf(p[2])]}</span>${esc(p[0])}</button>`).join('')}</div>
        <label>${d.kind === 'expense' ? 'Что купили' : 'Откуда деньги'}</label>
        <input id="descr" placeholder="${d.kind === 'expense' ? '7-Eleven' : 'Зарплата'}" value="${esc(d.descr)}">
      </div>
      ${d.kind === 'expense' ? `<div class="card"><label>Статья</label>
        <div class="chips">${CATS.map((c) => `<button class="btn ${c === d.cat ? 'on' : ''}" data-cat="${esc(c)}">${esc(c)}</button>`).join('')}</div></div>` : ''}
      <div class="card">
        <label>Когда</label>
        <div class="chips">${quick.map(([n, nm]) => `<button class="btn ${d.date === E.addDays(todayISO(), n) ? 'on' : ''}" data-day="${n}">${nm}</button>`).join('')}</div>
        <input type="date" id="date" style="margin-top:8px" value="${d.date}" max="${todayISO()}" aria-label="Дата">
      </div>
      <button class="btn main wide" id="go">${d.kind === 'expense' ? 'Записать трату' : 'Записать доход'}</button>
      <div class="hint" style="margin:8px 0 12px">Запись появляется сразу, на сервер уходит фоном. Можно вносить без сети</div>
      ${recent(d.kind)}`;
  }

  function recent(kind) {
    const list = S.ops.filter((o) => !o.deleted && o.kind === (kind === 'expense' ? 'expense' : 'topup')).slice(-5).reverse();
    if (!list.length) return '';
    return `<div class="card"><h3>Последние</h3><table>${list.map((o) => `<tr><td>${esc(o.descr || o.category)}</td>
      <td class="mut">${dm(o.date)}</td><td>${money(o.cur, +o.amount)}</td></tr>`).join('')}</table></div>`;
  }

  VIEW.add = () => form((S.draft = S.draft && S.draft.kind === 'expense' ? S.draft : draft('expense')));
  VIEW.income = () => form((S.draft = S.draft && S.draft.kind === 'topup' ? S.draft : draft('topup')));

  function submit() {
    const d = S.draft, amount = parseFloat(String(d.amount).replace(',', '.').replace(/[\s  ]/g, ''));
    if (!(amount > 0)) return toast('Напишите сумму', true);
    const [, cur, account] = PAYS[d.pay];
    S.draft = Object.assign(draft(d.kind), { pay: d.pay });
    putOp({ id: uid(), kind: d.kind, date: d.date, use_date: '', use_to: '', amount, cur, account,
      category: d.kind === 'expense' ? d.cat : 'пополнение', descr: d.descr || (d.kind === 'expense' ? d.cat : 'доход'),
      note: '', mode: 'now', wallet: '', units: 1, parent: '', amount2: '', cur2: '', account2: '',
      author: S.me.name, source: 'app', comp: '', rare: '', created: new Date().toISOString().slice(0, 19), deleted: '' });
    toast(d.kind === 'expense' ? 'Трата записана' : 'Доход записан');
    if (tg && tg.HapticFeedback) tg.HapticFeedback.notificationOccurred('success');
  }

  /* ---------- план-факт ---------- */

  const range = () => (S.range = S.range || E.monthOf(todayISO()));
  const dotOf = (m) => (m === '🔴' ? 'over' : m === '🟡' ? 'warn' : m === '🟢' ? 'ok' : '');
  const pcCell = (p, m) => (p === null ? '<span class="mut">–</span>' : num(p) + '%' + (m ? `<span class="dot ${dotOf(m)}"></span>` : ''));

  function label(a, b) {
    const [ma, mb] = E.monthOf(a);
    if (ma === a && mb === b) return MONTH[Number(a.slice(5, 7)) - 1] + ' ' + a.slice(0, 4);
    return a === b ? dm(a) : dm(a) + ' – ' + dm(b);
  }

  VIEW.report = (data) => {
    const [a, b] = range(), rep = E.report(data, a, b, S.basis, S.plan, todayISO(), S.hidden);
    if (S.open) return drill(rep, S.open);
    const barOf = (l) => {
      const col = l.perMark === '🔴' ? 'var(--danger)' : l.perMark === '🟡' ? 'var(--warn)' : 'var(--ok)';
      return `<div class="bar"><i style="width:${Math.max(2, Math.min(100, (l.per || 0) / 2))}%;background:${col}"></i></div>`;
    };
    return `<h2>План-факт</h2>
      <div class="card">
        <div class="row">
          <button class="btn" data-range="prev" aria-label="Период раньше">‹</button>
          <div class="grow" style="text-align:center"><b>${esc(label(a, b))}</b>
            <div class="hint">${rep.k ? 'прошло ' + rep.k + ' из ' + rep.n + ' дн.' : 'период ещё не начался'}</div></div>
          <button class="btn" data-range="next" aria-label="Период позже">›</button>
        </div>
        <div class="seg" style="margin-top:12px">
          <button data-preset="month" class="${rep.isMonth ? 'on' : ''}">Месяц</button>
          <button data-preset="week" class="${rep.n === 7 ? 'on' : ''}">Неделя</button>
          <button data-preset="day" class="${rep.n === 1 ? 'on' : ''}">День</button>
        </div>
        <div class="seg" style="margin-top:8px">
          <button data-basis="u" class="${S.basis === 'u' ? 'on' : ''}">По реализации</button>
          <button data-basis="p" class="${S.basis === 'p' ? 'on' : ''}">По оплате</button>
        </div>
      </div>
      <div class="card"><table>
        <tr><th>Статья</th><th>Факт, ฿</th><th>Темп</th><th>Месяц</th></tr>
        ${rep.lines.map((l) => l.hidden
          ? `<tr class="tap" data-unhide="${esc(l.id)}"><td>${esc(l.name)}</td><td colspan="3" class="mut">скрыта, вернуть</td></tr>`
          : `<tr class="tap" data-line="${esc(l.id)}"><td>${esc(l.name)}<div class="hint">план ${fmt(l.plan)}</div>${barOf(l)}</td>
             <td>${fmt(l.fact)}</td><td>${pcCell(l.per, l.perMark)}</td><td>${pcCell(l.mon, l.monMark)}</td></tr>`).join('')}
        <tr class="tot"><td>Итого<div class="hint">план ${fmt(rep.total.plan)}</div></td><td>${fmt(rep.total.fact)}</td>
          <td>${pcCell(rep.total.per, rep.total.perMark)}</td><td>${pcCell(rep.total.mon, rep.total.monMark)}</td></tr>
      </table>
      <div class="hint" style="margin-top:12px">${fmt(rep.sum.rub)}&#8239;₽ · ${fmt(rep.sum.thb)}&#8239;฿ · ${fmt(rep.sum.usd)}&#8239;$ по курсу ЦБ<br>
        Темп это факт к сегодняшнему дню против плана на прошедшие дни. ${S.basis === 'u' ? 'По оплате' : 'По реализации'} за эти дни: ${fmt(rep.other)}&#8239;฿</div>
      </div>
      ${S.hidden.lines.length ? '<button class="btn wide" data-show="1">Показать скрытые статьи</button>' : ''}
      <div class="hint">Нажмите на статью, чтобы увидеть, из чего она сложилась. Потери на обмене в план-факт не входят</div>${themeHtml()}`;
  };

  function drill(rep, lid) {
    const line = rep.lines.find((l) => l.id === lid) || { name: lid, fact: 0, plan: 0, per: null, perMark: '' };
    const of = E.lineOf(S.plan);
    const rows = rep.rows.filter((r) => of(r) === lid).sort((x, y) => y.thb - x.thb);
    const { sub, rough } = E.subOf(lid, rows);
    const keys = Object.keys(sub).filter((k) => sub[k] > 0.5);
    const clean = (s) => String(s || '').replace(/^[\u{1F300}-\u{1FAFF}☀-➿]\s*/u, '');
    return `<h2>${esc(line.name)}</h2>
      <div class="card">
        <div class="row"><button class="btn quiet" data-back="1">‹ К отчёту</button>
          <div class="grow hint" style="text-align:right">${esc(label(rep.a, rep.b))}</div></div>
        <div style="margin-top:8px;font-size:23px;line-height:28px;font-weight:700">${fmt(line.fact)}&#8239;฿</div>
        <div class="hint">из ${fmt(line.plan)}&#8239;฿ по плану, темп ${pcCell(line.per, line.perMark)}</div>
        ${keys.length ? `<table style="margin-top:12px">${keys.map((k) => `<tr><td>${esc(clean(k))}</td><td>${fmt(sub[k])}</td>
          <td class="mut">${num((sub[k] / line.fact) * 100)}%</td></tr>`).join('')}</table>` : ''}
        ${rough ? `<div class="hint" style="margin-top:8px">из них ${fmt(rough)}&#8239;฿ поделено по средней цене поездки за день</div>` : ''}
      </div>
      <div class="card"><table><tr><th>Дата</th><th>Трата</th><th>฿</th></tr>
        ${rows.slice(0, 40).map((r) => `<tr class="tap" data-op="${esc(r.op && r.op.id)}"><td class="mut">${dm(r.date)}</td>
          <td>${esc(clean(r.name))}${r.note ? ' <span class="mut">·&#8239;заметка</span>' : ''}</td><td>${fmt(r.thb)}</td></tr>`).join('')}
      </table>${rows.length > 40 ? `<div class="hint" style="margin-top:8px">Показаны 40 самых крупных из ${rows.length}</div>` : ''}</div>
      <button class="btn wide" data-hide="${esc(lid)}">Убрать статью из отчёта</button>`;
  }

  /* ---------- записи ---------- */

  VIEW.list = () => {
    const list = S.ops.filter((o) => !o.deleted && (S.me.owner || ['balance', 'topup'].indexOf(o.kind) < 0))
      .slice().sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).slice(0, 60);
    const kind = { use: 'занятие', topup: 'доход', balance: 'сверка', exchange: 'обмен' };
    if (!list.length) return `<h2>Записи</h2><div class="card"><h3>Пока пусто</h3>
      <div class="hint" style="margin-bottom:12px">Здесь появятся траты и доходы, которые вы внесёте</div>
      <button class="btn main wide" data-tab="add">Внести трату</button></div>`;
    return `<h2>Записи</h2>
      <div class="hint" style="margin-bottom:12px">Нажмите на запись, чтобы поправить сумму, статью, дату или удалить</div>
      <div class="card"><table>${list.map((o) => `<tr class="tap" data-op="${esc(o.id)}">
        <td>${esc(o.descr || o.category)}<div class="hint">${dm(o.date)} · ${esc(kind[o.kind] || o.category)} · ${accTag(o.account)} · ${esc(o.author || '')}</div></td>
        <td>${money(o.cur, +o.amount)}</td></tr>`).join('')}</table></div>`;
  };

  function sheetFor(id) {
    const o = S.ops.find((x) => x.id === id);
    if (!o) return '';
    return `<div class="sheet" id="sheet"><div>
      <h3>${esc(o.descr || o.category)}</h3>
      <div class="hint">${accTag(o.account)} · ${esc(o.author || '')}</div>
      <div class="row" style="margin-top:12px">
        <div class="grow"><label>Сумма</label><input id="e-amount" inputmode="decimal" value="${esc(o.amount)}"></div>
        <div class="grow"><label>Дата</label><input type="date" id="e-date" value="${esc(o.date)}"></div>
      </div>
      <label>Название</label><input id="e-descr" value="${esc(o.descr)}">
      <label>Комментарий: почему сумма такая</label><input id="e-note" value="${esc(o.note)}" placeholder="минус доля брата">
      ${o.kind === 'expense' ? `<label>Статья</label><div class="chips">${CATS.map((c) =>
        `<button class="btn ${c === (S.editCat || o.category) ? 'on' : ''}" data-ecat="${esc(c)}">${esc(c)}</button>`).join('')}</div>` : ''}
      <button class="btn main wide" id="e-save" style="margin-top:16px">Сохранить</button>
      <div class="row" style="margin-top:8px"><button class="btn grow del" id="e-del">Удалить</button>
        <button class="btn grow" id="e-close">Закрыть</button></div>
    </div></div>`;
  }

  /* ---------- баланс ---------- */

  VIEW.balance = () => {
    const b = E.balances(S.ops, S.rates, S.me.name);
    const R = E.rateOn(S.rates, todayISO());
    const accounts = [...new Set(PAYS.map((p) => p[2]).concat(S.ops.map((o) => o.account)).filter(Boolean))];
    let rub = 0;
    accounts.forEach((a) => b[a] && (rub += b[a].total * (R[b[a].cur] || 0)));
    return `<h2>Баланс</h2>
      <div class="card"><table>${accounts.map((a) => `<tr class="tap" data-acc="${esc(a)}"><td>${accTag(a)}
        <div class="hint">${b[a] ? 'сверено ' + dm(b[a].snap.date) : 'нажмите, чтобы сверить'}</div></td>
        <td>${b[a] ? money(b[a].cur, b[a].total) : '<span class="mut">–</span>'}</td></tr>`).join('')}</table>
        <div class="hint" style="margin-top:12px">Всё вместе по курсу ЦБ: ${fmt(rub)}&#8239;₽ · ${fmt(R.THB ? rub / R.THB : 0)}&#8239;฿ · ${fmt(R.USD ? rub / R.USD : 0)}&#8239;$<br>
        Траты обоих уменьшают остаток, сверки и доходы ваши</div></div>
      ${S.balAcc ? `<div class="sheet"><div><h3>Сверить «${esc(S.balAcc)}»</h3>
        <div class="hint">Сколько сейчас на счёте. После сверки бот считает от этой суммы</div>
        <input class="sum" id="b-amount" inputmode="decimal" placeholder="0" style="margin-top:12px">
        <button class="btn main wide" id="b-save" style="margin-top:16px">Записать остаток</button>
        <button class="btn wide" id="b-close" style="margin-top:8px">Отмена</button></div></div>` : ''}
      ${S.code ? `<div class="card hint">Код для второго человека: <b>${esc(S.code)}</b>, он отправляет боту «/join ${esc(S.code)}»</div>` : ''}`;
  };

  /* ---------- события ---------- */

  document.addEventListener('click', (e) => {
    const b = e.target.closest('button, tr.tap');
    if (!b) return;
    const d = b.dataset;
    if (d.setTheme) return setTheme(d.setTheme);
    if (d.tab) { S.tab = d.tab; S.open = null; return paint(); }
    if (d.pay !== undefined) { readForm(); S.draft.pay = +d.pay; return paint(); }
    if (d.cat) { readForm(); S.draft.cat = d.cat; return paint(); }
    if (d.day) { readForm(); S.draft.date = E.addDays(todayISO(), +d.day); return paint(); }
    if (b.id === 'pass-go') return tryPass();
    if (b.id === 'go') { readForm(); return submit(); }
    if (d.range) {
      const [a, bb] = range(), [ma, mb] = E.monthOf(a), isMonth = ma === a && mb === bb, n = E.days(a, bb);
      S.range = d.range === 'prev' ? (isMonth ? E.monthOf(E.addDays(a, -1)) : [E.addDays(a, -n), E.addDays(bb, -n)])
        : (isMonth ? E.monthOf(E.addDays(bb, 1)) : [E.addDays(a, n), E.addDays(bb, n)]);
      return paint();
    }
    if (d.preset) {
      S.range = d.preset === 'month' ? E.monthOf(todayISO())
        : d.preset === 'week' ? [E.weekStart(todayISO(), 1), E.addDays(E.weekStart(todayISO(), 1), 6)] : [todayISO(), todayISO()];
      return paint();
    }
    if (d.basis) { S.basis = d.basis; return paint(); }
    if (d.line) { S.open = d.line; return paint(); }
    if (d.back) { S.open = null; return paint(); }
    if (d.hide) { S.hidden.lines = S.hidden.lines.concat([d.hide]); S.open = null; return paint(); }
    if (d.unhide) { S.hidden.lines = S.hidden.lines.filter((x) => x !== d.unhide); return paint(); }
    if (d.show) { S.hidden = { lines: [], rows: [] }; return paint(); }
    if (d.acc) { S.balAcc = d.acc; return paint(); }
    if (b.id === 'b-close') { S.balAcc = null; return paint(); }
    if (b.id === 'b-save') return saveBalance();
    if (d.op) { S.edit = d.op; S.editCat = null; return paint(); }
    if (d.ecat) { S.editCat = d.ecat; return paint(); }
    if (b.id === 'e-close') { S.edit = null; S.editCat = null; return paint(); }
    if (b.id === 'e-save' || b.id === 'e-del') return saveEdit(b.id === 'e-del');
  });

  function saveBalance() {
    const acc = S.balAcc, cur = (PAYS.find((p) => p[2] === acc) || [, 'THB'])[1];
    const amount = parseFloat(document.getElementById('b-amount').value.replace(',', '.').replace(/[\s  ]/g, ''));
    if (!(amount >= 0)) return toast('Нужно число', true);
    S.balAcc = null;
    putOp({ id: uid(), kind: 'balance', date: todayISO(), amount, cur, account: acc, category: 'сверка',
      descr: 'сверка ' + acc, note: '', mode: 'now', units: 1, author: S.me.name, source: 'app',
      created: new Date().toISOString().slice(0, 19), deleted: '' });
    toast('Остаток записан');
  }

  function saveEdit(del) {
    const o = Object.assign({}, S.ops.find((x) => x.id === S.edit));
    if (del) o.deleted = 'true';
    else {
      const a = parseFloat(document.getElementById('e-amount').value.replace(',', '.').replace(/[\s  ]/g, ''));
      if (!(a > 0)) return toast('Нужна сумма больше нуля', true);
      o.amount = a;
      o.date = document.getElementById('e-date').value || o.date;
      o.descr = document.getElementById('e-descr').value;
      o.note = document.getElementById('e-note').value;
      if (S.editCat) o.category = S.editCat;
    }
    S.edit = null;
    S.editCat = null;
    putOp(o);
    toast(del ? 'Запись удалена' : 'Сохранено');
  }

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
        paint();
      }
    } finally {
      S.trying = false;
    }
  }

  function readForm() {
    if (!S.draft) return;
    const g = (id) => { const el = document.getElementById(id); return el ? el.value : null; };
    const a = g('amount'), ds = g('descr'), dt = g('date');
    if (a !== null) S.draft.amount = a;
    if (ds !== null) S.draft.descr = ds;
    if (dt) S.draft.date = dt;
  }
  document.addEventListener('input', (e) => { if (['amount', 'descr', 'date'].indexOf(e.target.id) >= 0) readForm(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'pass') tryPass(); });

  /* ---------- тема, как в мини-аппе падела ---------- */

  // Своя тема или как в Telegram. Выбор хранится на этом телефоне
  const THEMES = [['auto', 'Telegram'], ['light', 'Светлая'], ['dark', 'Тёмная']];
  let theme = (() => { try { return localStorage.getItem('money-theme') || 'auto'; } catch (e) { return 'auto'; } })();
  const themeSeg = () => `<div class="seg theme-seg">${THEMES.map(([k, t]) => `<button class="${theme === k ? 'on' : ''}" data-set-theme="${k}">${t}</button>`).join('')}</div>`;
  // В Telegram 6.10+ тема в меню «⋮», пункт «Настройки». Где его нет, старый Telegram или браузер, карточкой внизу отчёта
  const nativeSettings = () => !!tg && tg.isVersionAtLeast('6.10');
  const themeHtml = () => (nativeSettings() ? '' : `<div class="card"><h3>Тема</h3>${themeSeg()}</div>`);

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

  /* ---------- запуск ---------- */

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
    save(); // стирает пароль, который прошлая версия страницы запомнила в телефоне
    paint(); // только экран пароля: к серверу идём после ввода, чтобы ответ не открыл экран сам
  }

  // Берёт данные с сервера. Пароль не подошёл: ошибка NEED_PASS, экран остаётся запертым
  async function boot() {
    const st = await api('state');
    const mine = {};
    S.queue.forEach((o) => (mine[o.id] = o)); // то, что ещё не ушло, важнее серверного
    S.ops = st.ops.map((o) => mine[o.id] || o).concat(S.queue.filter((o) => !st.ops.some((x) => x.id === o.id)));
    Object.assign(S, { plan: st.plan, rates: st.rates, me: st.me, code: st.code, locked: false, bad: '' }); // сюда доходим только если сервер принял пароль
    save();
    paint();
    flush();
  }
  start();
})();
