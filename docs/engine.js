// Расчёты страницы: из записей таблицы делает строки трат и считает план-факт.
// Те же правила, что были в Telegram-боте: оплата вперёд тратится в день занятия, оплата за период делится по дням,
// обмен даёт только потерю против курса ЦБ. Проверки: test/engine.test.js и test/pool.test.js
(() => {
  'use strict';
  const NOPLAN = ['fees']; // потери на обмене: цена доступа к деньгам, в план-факт и итоги не идут
  // GROCERY: узкий список магазинов, по нему трата попадает в строку «Еда», даже если статья другая.
  // SHOPS: широкий, только для деления еды на продукты и рестораны. «Pop Mart» не магазин продуктов, поэтому «mart» только здесь
  const GROCERY = ['makro', 'макро', 'lotus', 'лотус', 'tops', 'топс', 'торс', 'villa', 'bilabila', '7-eleven', '7/1', 'продукт', 'фрукт'];
  const SHOPS = GROCERY.concat(['7/', '7:', 'севен', 'вилла', 'big c', 'батат', 'рынок', 'market', 'маркет', 'mart', 'овощ', 'мясо', 'вкусняшк']);
  const SHOP_EXACT = ['еда', 'продукты', 'вкусняшки', 'покушать'];
  const NEAR = 250; // ฿: поездка дешевле считается ближней

  const iso = (d) => d.toISOString().slice(0, 10);
  const day = (s) => new Date(s + 'T00:00:00Z');
  const addDays = (s, n) => { const d = day(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
  const days = (a, b) => Math.round((day(b) - day(a)) / 86400000) + 1;
  const monthOf = (s) => { const a = s.slice(0, 8) + '01', d = day(a); d.setUTCMonth(d.getUTCMonth() + 1); return [a, addDays(iso(d), -1)]; };
  const weekStart = (s, firstDay) => addDays(s, -((day(s).getUTCDay() - (firstDay || 0) + 7) % 7));

  // Курс к рублю на дату: берём последний известный день не позже нужного
  function rateOn(rates, date) {
    let best = null;
    for (const r of rates) if (r.date <= date && (!best || r.date > best.date)) best = r;
    // дата раньше первого известного курса: берём самый ранний, а не последний
    const r = best || rates.reduce((m, x) => (!m || x.date < m.date ? x : m), null) || {};
    return { RUB: 1, USD: +r.USD || 0, THB: +r.THB || 0, EUR: +r.EUR || 0, MYR: +r.MYR || 0 };
  }

  // Сумма из таблицы: число, «1 234,5» или пусто. Дата, в которую таблица превратила число, это NaN, а не год 2026
  const num = (x) => {
    if (typeof x === 'number') return x;
    const t = String(x === undefined || x === null ? '' : x).replace(/[\s\u00a0]/g, '').replace(',', '.');
    return t === '' ? 0 : /^-?\d+(\.\d+)?$/.test(t) ? +t : NaN;
  };
  // Валюта счёта по значку в названии: «Visa $» в долларах, даже если оплата с неё была в батах
  const accCur = (a) => ({ '฿': 'THB', $: 'USD', '₽': 'RUB' })[String(a || '').trim().slice(-1)] || '';

  const money = (op, rates) => {
    const R = rateOn(rates, op.date), k = R[op.cur] || 0, rub = (num(op.amount) || 0) * k;
    return { rub, thb: R.THB ? rub / R.THB : 0, usd: R.USD ? rub / R.USD : 0 };
  };

  // Запись таблицы -> одна или несколько строк трат. basis: '' обычная, pay оплата вперёд, use потребление
  function build(ops, rates) {
    const rows = [], byId = {};
    const live = ops.filter((o) => !o.deleted);
    live.forEach((o) => {
      if (o.kind === 'exchange') {
        const R = rateOn(rates, o.date);
        const loss = (+o.amount || 0) * (R[o.cur] || 0) - (+o.amount2 || 0) * (R[o.cur2] || 0);
        if (Math.abs(loss) > 0.005) {
          rows.push({
            id: o.id, date: o.date, basis: '', reason: o.cur + ' → ' + o.cur2, name: 'Потеря на обмене ' + o.cur + ' → ' + o.cur2,
            note: o.note || '', qty: loss, cur: 'RUB', rub: loss, thb: R.THB ? loss / R.THB : 0, usd: R.USD ? loss / R.USD : 0,
            comp: false, account: o.account, author: o.author, op: o,
          });
        }
        return;
      }
      if (o.kind !== 'expense') return; // use считаем ниже, balance и topup в траты не идут
      // кошелёк у заметки значит то же, что mode=prepaid у бота: оплата вперёд, тратится в день занятия
      const m = money(o, rates), ahead = o.mode === 'prepaid' || !!o.wallet, spread = o.mode === 'period' || (o.use_date && o.use_date !== o.date);
      const r = {
        id: o.id, date: o.date, basis: ahead || spread ? 'pay' : '', wallet: ahead ? o.wallet || '' : '',
        units: Math.max(1, +o.units || 1), reason: o.category || 'прочее', name: o.descr || '', note: o.note || '',
        qty: +o.amount || 0, cur: o.cur, rub: m.rub, thb: m.thb, usd: m.usd, comp: String(o.comp) === 'true',
        account: o.account, author: o.author, op: o,
      };
      rows.push(r);
      byId[o.id] = r;
    });
    const used = {}, dates = {}, skip = {};
    live.forEach((o) => {
      if (o.kind !== 'use') return;
      const p = byId[o.parent];
      if (!p) return;
      if (p.basis === '') { p.basis = 'pay'; p.units = 1; p.wallet = p.wallet || p.reason; } // обычной оплате поставили день реализации
      // у периода и «другого дня» сумма уже разложена, а сверх числа занятий делить нечего: такая отметка легла бы второй раз
      if (!(p.wallet || p.op.mode === 'prepaid') || (used[p.id] || 0) >= p.units) { skip[o.id] = true; return; }
      used[p.id] = (used[p.id] || 0) + 1;
      (dates[p.id] = dates[p.id] || []).push(o.use_date || o.date);
      if (!o.use_to) rows.push(part(p, o.use_date || o.date, 1 / p.units, o.id, '🎟 ' + p.name, o.note || ''));
    });
    live.forEach((o) => {  // период и другая дата реализации: поровну на каждый день
      let p = null, share = 1, name = '';
      // у предоплаты use_date не читаем: она тратится только по отметкам, иначе сумма легла бы дважды
      if (o.kind === 'expense' && o.mode !== 'prepaid' && !o.wallet && (o.mode === 'period' || (o.use_date && o.use_date !== o.date))) {
        p = byId[o.id];
        name = p && p.name + (o.mode === 'period' ? ' (период)' : '');
      } else if (o.kind === 'use' && o.use_to && byId[o.parent] && !skip[o.id]) {
        p = byId[o.parent];
        share = 1 / p.units;
        name = '🎟 ' + p.name;
      }
      if (!p) return;
      // конец раньше начала: всю сумму на первый день, иначе она пропала бы из отчёта и навсегда осталась в пуле
      const a = o.use_date || o.date, n = Math.max(1, days(a, o.use_to || a));
      // доля дня через «#»: в id записей из выписки и бота уже есть «:номер», по нему все записи склеились бы в одну
      for (let i = 0; i < n; i++) rows.push(part(p, addDays(a, i), share / n, o.id + '#' + i, name, o.note || ''));
    });
    const prepaid = rows.filter((r) => r.basis === 'pay' && r.wallet && !r.comp).map((r) => ({
      id: r.id, name: r.name, wallet: r.wallet, date: r.date, qty: r.qty, cur: r.cur, thb: r.thb,
      units: r.units, used: used[r.id] || 0, left: r.units - (used[r.id] || 0), dates: (dates[r.id] || []).sort(), reason: r.reason,
    }));
    rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    return { rows, prepaid };
  }

  const part = (p, date, frac, id, name, note) => ({
    id, date, basis: 'use', wallet: '', units: 0, reason: p.reason, name, note: note || p.note, qty: p.qty * frac,
    cur: p.cur, rub: p.rub * frac, thb: p.thb * frac, usd: p.usd * frac, comp: p.comp, account: p.account, author: p.author, op: p.op,
  });

  // Какая строка плана: сначала совпадение по названию (психолог, массаж), потом магазины в еду, потом по статье
  function lineOf(plan) {
    const byReason = {};
    plan.forEach((l) => String(l.reasons || '').split(',').forEach((x) => x.trim() && (byReason[x.trim()] = l.id)));
    return (r) => {
      const nm = (r.name || '').toLowerCase();
      for (const l of plan) if (String(l.match || '').split(',').some((x) => x.trim() && nm.includes(x.trim()))) return l.id;
      // магазин в названии важнее статьи: «TBB (Lotus By Pass)» со статьёй «прочее» это всё равно еда
      if (GROCERY.some((g) => nm.includes(g))) return 'food';
      return byReason[r.reason] || 'oneoff';
    };
  }

  const pct = (f, L) => (L ? Math.round((f / L) * 100) : null);
  // План за отрезок: календарный месяц берёт месячную сумму, иначе месяц переводим в дни
  const planIn = (month, a, b) => (monthOf(a)[0] === a && monthOf(a)[1] === b ? month : (month * 12 / 365.25) * days(a, b));
  const mark = (p) => (p === null ? '' : p > 100 ? '🔴' : p >= 80 ? '🟡' : '🟢');

  // Строки за отрезок дат. basis u: по реализации (потреблено), p: по оплате
  function inRange(rows, a, b, basis, plan) {
    const skip = basis === 'u' ? 'pay' : 'use', of = lineOf(plan);
    return rows.filter((r) => r.date >= a && r.date <= b && !r.comp && r.basis !== skip && NOPLAN.indexOf(of(r)) < 0);
  }

  // План-факт: по каждой строке факт, план на отрезок, темп к сегодня и доля месячной нормы
  function report(data, a, b, basis, plan, today, hidden) {
    const of = lineOf(plan), n = days(a, b), isMonth = monthOf(a)[0] === a && monthOf(a)[1] === b;
    const upto = b < today ? b : today, k = today < a ? 0 : Math.min(n, days(a, upto));
    const hide = hidden || { lines: [], rows: [] };
    const all = inRange(data.rows, a, b, basis, plan);
    const rows = all.filter((r) => hide.lines.indexOf(of(r)) < 0 && hide.rows.indexOf(r.id) < 0);
    const fact = {}, factTo = {}, fx = {};
    rows.forEach((r) => {
      const l = of(r), f = (fx[l] = fx[l] || { thb: 0, rub: 0, usd: 0 });
      f.thb += r.thb; f.rub += r.rub; f.usd += r.usd;
      fact[l] = (fact[l] || 0) + r.thb;
      if (r.date <= upto) factTo[l] = (factTo[l] || 0) + r.thb;
    });
    const lines = plan.filter((l) => NOPLAN.indexOf(l.id) < 0).map((l) => {
      const month = +l.month_thb || 0, lim = planIn(month, a, b);
      const per = k ? pct(factTo[l.id] || 0, (lim * k) / n) : null;
      return { id: l.id, name: l.name, fact: fact[l.id] || 0, factTo: factTo[l.id] || 0, plan: lim, month,
        pc: pct(fact[l.id] || 0, lim), fx: fx[l.id] || { thb: 0, rub: 0, usd: 0 },
        per, perMark: mark(per), mon: pct(fact[l.id] || 0, month), monMark: mark(pct(fact[l.id] || 0, month)),
        hidden: hide.lines.indexOf(l.id) >= 0 };
    }).filter((l) => l.fact || l.plan || l.hidden);
    const vis = lines.filter((l) => !l.hidden);
    const F = vis.reduce((s, l) => s + l.fact, 0), Ft = vis.reduce((s, l) => s + l.factTo, 0);
    const L = vis.reduce((s, l) => s + l.plan, 0), M = vis.reduce((s, l) => s + l.month, 0);
    const perT = k ? pct(Ft, (L * k) / n) : null;
    // итог = сумма видимых строк плана во всех трёх валютах, иначе при смене валюты «Итого» охватывал бы разные траты
    const sum = { rub: vis.reduce((s, l) => s + l.fx.rub, 0), thb: F, usd: vis.reduce((s, l) => s + l.fx.usd, 0) };
    return { a, b, n, k, upto, isMonth, lines, rows, sum,
      total: { fact: F, plan: L, month: M, pc: pct(F, L), fx: sum, per: perT, perMark: mark(perT), mon: pct(F, M), monMark: mark(pct(F, M)) },
      other: inRange(data.rows, a, b, basis === 'u' ? 'p' : 'u', plan).reduce((s, r) => s + r.thb, 0) };
  }

  // Оплачено, но ещё не использовано на дату T: оплата вперёд минус её доли, реализованные к T.
  // Доли (basis use) указывают на оплату через op. Остаток меньше нуля бывает, когда пользовались раньше, чем заплатили: берём 0
  function pool(data, T) {
    const left = {};
    data.rows.forEach((r) => {
      if (r.basis === 'pay' && !r.comp && r.date <= T) left[r.op.id] = { r, thb: r.thb, rub: r.rub, usd: r.usd };
    });
    data.rows.forEach((r) => {
      const x = r.basis === 'use' && r.date <= T && left[r.op.id];
      if (x) { x.thb -= r.thb; x.rub -= r.rub; x.usd -= r.usd; }
    });
    const pre = {};
    data.prepaid.forEach((p) => (pre[p.id] = p));
    return Object.keys(left).map((id) => {
      const { r, thb, rub, usd } = left[id], o = r.op, p = pre[id];
      const out = { id, op: o, name: r.name, reason: r.reason, thb: Math.max(0, thb), rub: Math.max(0, rub), usd: Math.max(0, usd) };
      if (p) {
        const done = p.dates.filter((d) => d <= T).length, next = p.dates.find((d) => d > T) || '';
        return Object.assign(out, { type: p.units > 1 || p.dates.length ? 'sub' : 'unknown', units: p.units, left: p.units - done, when: next });
      }
      if (o.mode === 'period') {
        const from = addDays(T, 1) > o.use_date ? addDays(T, 1) : o.use_date;
        return Object.assign(out, { type: 'period', when: from, to: o.use_to });
      }
      return Object.assign(out, { type: 'day', when: o.use_date || '' });
    }).filter((x) => x.thb >= 1);
  }

  // Еда делится на магазин, доставку Grab и рестораны
  function foodSub(r) {
    const nm = ((r.name || '') + ' ' + (r.note || '')).toLowerCase();
    if (nm.includes('grab') || nm.includes('доставка')) return '🛵 Доставка';
    const base = (r.name || '').replace(/\s*\([^)]*\)|🎟 /g, '').trim().toLowerCase();
    return SHOP_EXACT.indexOf(base) >= 0 || SHOPS.some((g) => nm.includes(g)) ? '🛒 Продукты' : '🍽 Рестораны';
  }

  // Такси по цене одной поездки: суммы берём из описания «поездки: 133, 139», иначе делим день поровну
  function taxiSplit(rows) {
    const out = { ['🚕 Рядом, до ' + NEAR + ' ฿']: 0, ['🚗 Далеко, от ' + NEAR + ' ฿']: 0 };
    let rough = 0;
    rows.forEach((r) => {
      const k = r.qty ? r.thb / r.qty : 1, txt = (r.name || '') + ' ' + (r.note || '');
      const m = txt.match(/поездки:\s*([\d ,.]+)/);
      let xs;
      if (m) xs = m[1].split(',').map((x) => parseFloat(x.replace(/\s/g, '').replace(',', '.')) * k).filter((x) => x > 0);
      else {
        const c = txt.match(/поездо?к?и?:\s*(\d+)/), cnt = c ? +c[1] : 1;
        xs = Array(cnt).fill(r.thb / cnt);
        if (cnt > 1) rough += r.thb;
      }
      xs.forEach((x) => (out[x < NEAR ? '🚕 Рядом, до ' + NEAR + ' ฿' : '🚗 Далеко, от ' + NEAR + ' ฿'] += x));
    });
    return { sub: out, rough };
  }

  function subOf(lid, rows) {
    if (lid === 'food') {
      const sub = {};
      rows.forEach((r) => (sub[foodSub(r)] = (sub[foodSub(r)] || 0) + r.thb));
      return { sub, rough: 0 };
    }
    return lid === 'taxi' ? taxiSplit(rows) : { sub: {}, rough: 0 };
  }

  // Порядок записей во времени: сначала дата, в один день время внесения. По id нельзя: у сверки, внесённой задним числом,
  // id новый, и все траты между её датой и сегодняшним днём выпали бы из остатка
  const byTime = (x, y) => (x.date !== y.date ? (x.date < y.date ? -1 : 1) : String(x.created || '') < String(y.created || '') ? -1 : String(x.created || '') > String(y.created || '') ? 1 : 0);
  const after = (o, s) => byTime(o, s) > 0;

  // Движения по каждому счёту и сверки владельца по порядку. Бюджет общий: траты обоих вычитаются
  function ledger(ops, rates, owner) {
    const live = ops.filter((o) => !o.deleted && (o.author === owner || o.kind === 'expense'));
    const out = {};
    [...new Set(live.map((o) => o.account).concat(live.map((o) => o.account2)).filter(Boolean))].forEach((acc) => {
      const snaps = live.filter((o) => o.kind === 'balance' && o.account === acc && o.author === owner).sort(byTime);
      if (!snaps.length) return;
      const cur = accCur(acc) || snaps[snaps.length - 1].cur;
      const conv = (x, from, date) => {
        if (from === cur) return x;
        const R = rateOn(rates, date);
        return R[cur] ? (x * (R[from] || 0)) / R[cur] : 0;
      };
      // запись с непонятной суммой не считаем, а показываем: одна такая делала «не число» из всего остатка
      const moves = [], bad = [];
      const add = (o, x, from, sign, t) => { const v = num(x); if (isFinite(v) && from) moves.push({ o, x: sign * conv(v, from, o.date), t }); else bad.push(o); };
      live.forEach((o) => {
        if (o.account === acc && o.kind === 'expense') add(o, o.amount, o.cur, -1, 'spent');
        if (o.account === acc && o.kind === 'exchange') add(o, o.amount, o.cur, -1, 'exOut');
        if (o.account === acc && o.kind === 'topup') add(o, o.amount, o.cur, 1, 'income');
        if (o.kind === 'exchange' && o.account2 === acc) add(o, o.amount2 === '' || o.amount2 === undefined ? NaN : o.amount2, o.cur2, 1, 'exIn');
      });
      moves.sort((m, n) => byTime(m.o, n.o));
      const ok = snaps.filter((sn) => isFinite(num(sn.amount)) && sn.cur);
      snaps.filter((sn) => ok.indexOf(sn) < 0).forEach((sn) => bad.push(sn));
      if (!ok.length) return;
      out[acc] = { cur, snaps: ok, moves, bad, amt: (sn) => conv(num(sn.amount), sn.cur, sn.date) };
    });
    return out;
  }

  // Остаток счёта сейчас: последняя по времени сверка плюс всё, что записано после неё
  function balances(ops, rates, owner) {
    const L = ledger(ops, rates, owner), out = {};
    Object.keys(L).forEach((acc) => {
      const { cur, snaps, moves, amt } = L[acc], s = snaps[snaps.length - 1];
      const mv = moves.filter((m) => after(m.o, s)).map((m) => [m.o, m.x]);
      out[acc] = { cur, snap: s, moves: mv, bad: L[acc].bad, total: amt(s) + mv.reduce((x, m) => x + m[1], 0) };
    });
    return out;
  }

  // История сверок: что было по прошлой сверке, сколько ушло и пришло между ними, сколько должно было остаться и сколько
  // оказалось. Расхождение: деньги, которые ушли или пришли, но не записаны
  function checks(ops, rates, owner) {
    const L = ledger(ops, rates, owner), out = [];
    Object.keys(L).forEach((acc) => {
      const { cur, snaps, moves, amt } = L[acc];
      snaps.forEach((s, i) => {
        const prev = snaps[i - 1] || null, f = { spent: 0, income: 0, exIn: 0, exOut: 0 };
        if (prev) moves.forEach((m) => { if (after(m.o, prev) && !after(m.o, s)) f[m.t] += m.x; });
        const expected = prev ? amt(prev) + f.spent + f.income + f.exIn + f.exOut : null;
        out.push({ acc, cur, snap: s, prev, flows: f, expected, actual: amt(s), diff: prev ? amt(s) - expected : null });
      });
    });
    return out.sort((x, y) => byTime(x.snap, y.snap));
  }

  // Остаток каждого счёта на конец каждого дня отрезка. Счёт без сверки до этого дня ещё не известен: null
  function balanceSeries(ops, rates, owner, a, b) {
    const L = ledger(ops, rates, owner), out = {};
    Object.keys(L).forEach((acc) => {
      const { cur, snaps, moves, amt } = L[acc], pts = [];
      for (let d = a; d <= b; d = addDays(d, 1)) {
        let s = null;
        for (const x of snaps) if (x.date <= d) s = x; // сверки по порядку: последняя не позже дня
        if (!s) { pts.push(null); continue; }
        let v = amt(s);
        moves.forEach((m) => { if (after(m.o, s) && m.o.date <= d) v += m.x; });
        pts.push(v);
      }
      out[acc] = { cur, pts };
    });
    return out;
  }

  // Динамика: суммы за каждый день, неделю (с понедельника) или месяц, по строкам плана или по своему ключу (статье).
  // Те же строки, что в план-факте: свернув все корзины, получим факт отчёта за этот отрезок
  function series(data, a, b, step, basis, plan, keyOf) {
    const of = keyOf || lineOf(plan), out = [], at = {};
    if (step === 'week') { a = weekStart(a, 1); b = addDays(weekStart(b, 1), 6); }
    if (step === 'month') { a = monthOf(a)[0]; b = monthOf(b)[1]; }
    for (let s = a; s <= b;) {
      let e = step === 'day' ? s : step === 'week' ? addDays(weekStart(s, 1), 6) : monthOf(s)[1];
      for (let d = s; d <= e; d = addDays(d, 1)) at[d] = out.length;
      out.push({ a: s, b: e, by: {}, total: { thb: 0, rub: 0, usd: 0 } });
      s = addDays(e, 1);
    }
    inRange(data.rows, a, b, basis, plan).forEach((r) => {
      const k = out[at[r.date]], l = of(r), f = (k.by[l] = k.by[l] || { thb: 0, rub: 0, usd: 0 });
      ['thb', 'rub', 'usd'].forEach((c) => { f[c] += r[c]; k.total[c] += r[c]; });
    });
    return out;
  }

  const baseId = (id) => String(id).replace(/#\d+$/, ''); // доля дня -> id самой оплаты

  window.Engine = { num, accCur, baseId, build, report, inRange, lineOf, rateOn, money, balances, checks, balanceSeries, series, byTime, subOf, foodSub, taxiSplit, pool, planIn,
    monthOf, weekStart, addDays, days, iso, pct, mark, NOPLAN, NEAR };
})();
