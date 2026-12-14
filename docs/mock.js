// Выдуманные данные: страница без ?api= открывается на них, всё считается от сегодняшней даты, настоящих сумм здесь нет.
// Подобраны так, чтобы на неделе еда была около 115% плана, такси за вчера около 250% дневного, остальное 40–90%.
// Подарки сегодня дают перерасход и на месяце: отчёт открывается на месяце, красный хвост полосы виден сразу
(() => {
  'use strict';
  // день по часам телефона, как todayISO в app.js: иначе вечером по Бангкоку mock и страница разойдутся на сутки
  const base = new Date(Date.now() - new Date().getTimezoneOffset() * 60000);
  const d = (n) => new Date(base.getTime() + n * 86400000).toISOString().slice(0, 10);
  const today = d(0);
  const monthStart = (k) => { const x = new Date(today + 'T00:00:00Z'); x.setUTCDate(1); x.setUTCMonth(x.getUTCMonth() + k); return x.toISOString().slice(0, 10); };
  const plus = (s, n) => { const x = new Date(s + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  let seq = 0;
  const E_byTime = (x, y) => (x.date !== y.date ? (x.date < y.date ? -1 : 1) : x.created < y.created ? -1 : x.created > y.created ? 1 : 0);
  // id как у настоящих записей бота и выписки («bot:12»): на «m12» не ловилась склейка строк по «:номер».
  // created как у настоящих записей: по нему остаток решает, что в один день было после сверки
  const op = (o) => Object.assign({ id: 'bot:' + ++seq, created: (o.date || '') + (o.kind === 'balance' ? 'T08:00:00' : 'T12:00:00'), kind: 'expense', cur: 'THB', account: 'наличные ฿', mode: 'now', use_date: '', use_to: '',
    units: 1, wallet: '', parent: '', note: '', author: 'Костя', source: 'mock', comp: '', deleted: '' }, o);
  const ops = [];

  // Каждый день еда, каждый третий такси. Суммы еды повторяются по кругу в 7 дней: любая неделя даёт 5 290 ฿
  const FOOD = ['Makro', '7-Eleven', 'Subway', 'Grab, доставка еды'];
  const FOOD_THB = [1290, 360, 620, 790, 1150, 420, 660];
  const TRIPS = [[133, 400], [149, 133], [400, 133, 133], [220, 95]];
  let k = 0;
  const who = () => (++k % 4 === 0 ? 'Алёна' : 'Костя');
  const pay = () => (k % 2 ? { account: 'наличные ฿' } : { account: 'Visa $' });
  for (let n = -62; n <= 0; n++) {
    const i = n + 62;
    ops.push(op(Object.assign({ date: d(n), amount: FOOD_THB[i % 7], category: 'еда', descr: FOOD[i % 4], author: who() }, pay())));
    if ((n + 1) % 3 === 0) {
      const trips = n === -1 ? [340, 400] : TRIPS[i % 4];
      ops.push(op(Object.assign({ date: d(n), amount: trips.reduce((s, x) => s + x, 0), category: 'такси',
        descr: 'такси Bolt, поездки: ' + trips.join(', '), author: who() }, pay())));
    }
    if ((n + 2) % 7 === 0) ops.push(op({ date: d(n), amount: 7000, cur: 'RUB', account: 'Т-Банк ₽', category: 'здоровье', descr: 'психолог' }));
    if ((n + 3) % 7 === 0) ops.push(op({ date: d(n), amount: 450, category: 'массаж', descr: 'массаж', author: 'Алёна' }));
  }

  // Аренда первого числа на 30 дней: последняя оплата ещё не прожита и лежит в пуле
  [-2, -1, 0].forEach((m) => {
    const a = monthStart(m);
    ops.push(op({ date: a, amount: 15000, account: 'Visa $', category: 'жильё', descr: 'аренда', mode: 'period', use_date: a, use_to: plus(a, 29) }));
    const g = plus(a, 2);
    if (g <= today) ops.push(op({ date: g, amount: 21.76, cur: 'USD', account: 'Visa $', category: 'подписка', descr: 'Google One' }));
  });

  ops.push(op({ date: d(-10), amount: 3000, account: 'Visa $', category: 'здоровье', descr: 'линзы', mode: 'period', use_date: d(-10), use_to: d(50) }));
  ops.push(op({ date: d(-1), amount: 1500, category: 'спорт', descr: 'падел, корт', use_date: d(7), note: 'бронь через неделю' }));
  ops.push(op({ date: d(-4), amount: 450, category: 'спорт', descr: 'падел', mode: 'prepaid', wallet: 'спорт', units: 1 }));
  const vocal = op({ date: d(-21), amount: 15000, category: 'хобби', descr: 'вокал 20 занятий', mode: 'prepaid', wallet: 'вокал', units: 20, author: 'Алёна' });
  ops.push(vocal);
  [-20, -13, -6, 3].forEach((n) => ops.push(op({ kind: 'use', date: d(n), use_date: d(n), amount: '', parent: vocal.id, author: 'Алёна' })));
  ops.push(op({ date: d(-3), amount: 1200, category: 'хобби', descr: 'гончарка', use_date: d(-5), note: 'заплатили после занятия' }));
  ops.push(op({ date: d(-15), amount: 150, cur: 'MYR', account: 'Visa $', category: 'покупки', descr: 'Uniqlo, Куала-Лумпур' }));
  ops.push(op({ date: d(-4), amount: 400, category: 'отдых', descr: 'кино', author: 'Алёна' }));
  ops.push(op({ date: d(-2), amount: 1290, category: 'подарки', descr: 'Pop Mart' }));
  ops.push(op({ date: d(0), amount: 7500, account: 'Visa $', category: 'подарки', descr: 'день рождения мамы' }));
  ops.push(op({ date: d(0), amount: 500, category: 'прочее', descr: 'ремонт телефона' }));
  ops.push(op({ date: d(-40), amount: 1900, category: 'путешествия', descr: 'виза' }));
  ops.push(op({ date: d(-8), amount: 380, category: 'быт', descr: 'стирка' }));
  ops.push(op({ kind: 'exchange', date: d(-10), amount: 100000, cur: 'RUB', account: 'Т-Банк ₽', amount2: 1180, cur2: 'USD', account2: 'Visa $', category: 'обмен', descr: '₽ → $' }));
  ops.push(op({ kind: 'topup', date: d(-10), amount: 150000, cur: 'RUB', account: 'Т-Банк ₽', category: 'пополнение', descr: 'зарплата' }));
  ops.push(op({ kind: 'balance', date: d(-10), amount: 20000, category: 'сверка', descr: 'сверка наличные ฿' }));
  ops.push(op({ kind: 'balance', date: d(-10), amount: 2000, cur: 'USD', account: 'Visa $', category: 'сверка', descr: 'сверка Visa $' }));
  ops.push(op({ kind: 'balance', date: d(-10), amount: 90000, cur: 'RUB', account: 'Т-Банк ₽', category: 'сверка', descr: 'сверка Т-Банк ₽' }));
  // Сверки раньше: на них видно, как остаток менялся, и расхождение между записями и тем, что оказалось на счёте
  [[-40, 35000, 3500, 120000], [-25, 26000, 2600, 0]].forEach(([n, cash, visa, tb]) => {
    ops.push(op({ kind: 'balance', date: d(n), amount: cash, category: 'сверка', descr: 'сверка наличные ฿' }));
    ops.push(op({ kind: 'balance', date: d(n), amount: visa, cur: 'USD', account: 'Visa $', category: 'сверка', descr: 'сверка Visa $' }));
    if (tb) ops.push(op({ kind: 'balance', date: d(n), amount: tb, cur: 'RUB', account: 'Т-Банк ₽', category: 'сверка', descr: 'сверка Т-Банк ₽' }));
  });
  ops.sort((a, b) => E_byTime(a, b));

  let plan = [
    { id: 'housing', name: 'Жильё', reasons: 'жильё', match: '', month_thb: 17000, noplan: '' },
    { id: 'food', name: 'Еда', reasons: 'еда', match: '', month_thb: 20000, noplan: '' },
    { id: 'hobby', name: 'Хобби и спорт', reasons: 'хобби,спорт', match: '', month_thb: 12000, noplan: '' },
    { id: 'taxi', name: 'Такси', reasons: 'такси,транспорт', match: '', month_thb: 9000, noplan: '' },
    { id: 'subs', name: 'Подписки', reasons: 'подписка,связь', match: '', month_thb: 4000, noplan: '' },
    { id: 'home', name: 'Быт и здоровье', reasons: 'быт,здоровье', match: '', month_thb: 2000, noplan: '' },
    { id: 'psych', name: 'Психолог', reasons: '', match: 'психолог', month_thb: 14000, noplan: '' },
    { id: 'massage', name: 'Массаж', reasons: 'массаж', match: 'массаж', month_thb: 3000, noplan: '' },
    { id: 'fun', name: 'Покупки и отдых', reasons: 'покупки,отдых', match: '', month_thb: 4000, noplan: '' },
    { id: 'gifts', name: 'Подарки', reasons: 'подарки', match: '', month_thb: 8000, noplan: '' },
    { id: 'oneoff', name: 'Визы и разовое', reasons: 'путешествия,прочее,налоги,переводы', match: '', month_thb: 3000, noplan: '' },
    { id: 'fees', name: 'Комиссии', reasons: 'RUB → USD,USD → THB', match: '', month_thb: 5000, noplan: 'да' },
  ];

  // Курс раз в неделю за 100 дней: бат дорожает с 2,35 до 2,50 ₽, доллар с 80 до 84, ринггит с 18,5 до 19,5
  const rates = [];
  for (let w = 0; w <= 14; w++) {
    const t = w / 14, r4 = (x) => Math.round(x * 10000) / 10000;
    rates.push({ date: d(-98 + w * 7), USD: r4(80 + 4 * t), THB: r4(2.35 + 0.15 * t), EUR: r4(93 + 4 * t), MYR: r4(18.5 + t) });
  }

  window.MockApi = async (action, data) => {
    await new Promise((ok) => setTimeout(ok, 120));
    if (String(data.pass || '') !== '1234') throw new Error('NEED_PASS'); // в примере пароль 1234, настоящий лежит в свойствах скрипта
    if (action === 'state') return { me: { id: '1', name: 'Костя', owner: true }, ops, plan, rates, users: [{ name: 'Костя', role: 'owner' }, { name: 'Алёна', role: 'member' }], code: 'demo42' };
    if (action === 'saveOps') {
      (data.ops || []).forEach((o) => {
        const i = ops.findIndex((x) => x.id === o.id);
        if (i < 0) ops.push(o); else ops[i] = o;
      });
      return { ok: true, saved: (data.ops || []).length, rates };
    }
    if (action === 'setPlan') { plan = data.plan || []; return { ok: true, plan }; }
    return { ok: true };
  };
})();
