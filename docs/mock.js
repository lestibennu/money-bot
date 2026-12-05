// Выдуманные данные, чтобы страница открывалась без сервера: так её можно показать и потыкать.
// Настоящие суммы лежат только в Google-таблице, сюда они не попадают.
(() => {
  'use strict';
  const d = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const m0 = new Date().toISOString().slice(0, 8) + '01';
  const op = (o) => Object.assign({ kind: 'expense', cur: 'THB', account: 'наличные ฿', mode: 'now', units: 1, author: 'Костя', source: 'mock', deleted: '' }, o);
  const ops = [
    op({ id: 'm1', date: m0, amount: 15000, category: 'жильё', descr: 'аренда', mode: 'period', use_date: d(-28), use_to: d(2) }),
    op({ id: 'm2', date: d(-20), amount: 15000, category: 'хобби', descr: 'вокал 20 занятий', mode: 'prepaid', wallet: 'вокал', units: 20 }),
    op({ id: 'm3', kind: 'use', date: d(-13), use_date: d(-13), parent: 'm2' }),
    op({ id: 'm4', kind: 'use', date: d(-6), use_date: d(-6), parent: 'm2' }),
    op({ id: 'm5', date: d(-12), amount: 1275, category: 'еда', descr: 'Makro' }),
    op({ id: 'm6', date: d(-9), amount: 372, category: 'еда', descr: '7-Eleven' }),
    op({ id: 'm7', date: d(-8), amount: 640, category: 'еда', descr: 'Subway' }),
    op({ id: 'm8', date: d(-7), amount: 820, category: 'еда', descr: 'Grab (доставка еды)' }),
    op({ id: 'm9', date: d(-7), amount: 666, category: 'такси', descr: 'такси Bolt, поездки: 400, 133, 133' }),
    op({ id: 'm10', date: d(-5), amount: 282, category: 'такси', descr: 'такси Bolt, поездки: 149, 133' }),
    op({ id: 'm11', date: d(-4), amount: 450, category: 'спорт', descr: 'падел бронь', mode: 'prepaid', wallet: 'падел', units: 1 }),
    op({ id: 'm12', kind: 'use', date: d(-3), use_date: d(-3), parent: 'm11' }),
    op({ id: 'm13', date: d(-3), amount: 7000, cur: 'RUB', account: 'Т-Банк ₽', category: 'здоровье', descr: 'психолог' }),
    op({ id: 'm14', date: d(-2), amount: 450, category: 'массаж', descr: 'массаж' }),
    op({ id: 'm15', date: d(-2), amount: 2350, category: 'подарки', descr: 'Pop Mart' }),
    op({ id: 'm16', date: d(-1), amount: 21.76, cur: 'USD', account: 'Visa $', category: 'подписка', descr: 'Google One' }),
    op({ id: 'm17', kind: 'exchange', date: d(-10), amount: 100000, cur: 'RUB', account: 'Т-Банк ₽', amount2: 1150, cur2: 'USD', account2: 'Visa $', category: 'обмен', descr: '₽ → $' }),
    op({ id: 'm18', kind: 'topup', date: d(-10), amount: 150000, cur: 'RUB', account: 'Т-Банк ₽', category: 'пополнение', descr: 'зарплата' }),
    op({ id: 'm19', kind: 'balance', date: d(-10), amount: 12000, category: 'сверка', descr: 'сверка наличные ฿' }),
  ];
  const plan = [
    { id: 'housing', name: 'Жильё', reasons: 'жильё', match: '', month_thb: 17000, noplan: '' },
    { id: 'food', name: 'Еда', reasons: 'еда', match: '', month_thb: 20000, noplan: '' },
    { id: 'hobby', name: 'Хобби (занятия)', reasons: 'хобби,спорт', match: '', month_thb: 12000, noplan: '' },
    { id: 'taxi', name: 'Такси', reasons: 'такси,транспорт', match: '', month_thb: 9000, noplan: '' },
    { id: 'subs', name: 'Подписки', reasons: 'подписка', match: '', month_thb: 4000, noplan: '' },
    { id: 'home', name: 'Быт и здоровье', reasons: 'быт,здоровье', match: '', month_thb: 2000, noplan: '' },
    { id: 'psych', name: 'Психолог', reasons: '', match: 'психолог', month_thb: 5800, noplan: '' },
    { id: 'massage', name: 'Массаж', reasons: 'массаж', match: 'массаж', month_thb: 1800, noplan: '' },
    { id: 'fun', name: 'Покупки и развлечения', reasons: 'покупки,отдых', match: '', month_thb: 4000, noplan: '' },
    { id: 'gifts', name: 'Подарки', reasons: 'подарки', match: '', month_thb: 8000, noplan: '' },
    { id: 'oneoff', name: 'Визы и разовое', reasons: 'путешествия,прочее,налоги,переводы', match: '', month_thb: 3000, noplan: '' },
    { id: 'fees', name: 'Комиссии', reasons: 'RUB → USD,USD → THB', match: '', month_thb: 5000, noplan: 'да' },
  ];
  const rates = [{ date: d(-60), USD: 82.2, THB: 2.42, EUR: 95, MYR: 19.5 }];

  window.MockApi = async (action, data) => {
    await new Promise((ok) => setTimeout(ok, 120));
    if (String(data.pass || '') !== '1234') throw new Error('NEED_PASS'); // в примере пароль 1234, настоящий лежит в свойствах скрипта
    if (action === 'state') return { me: { id: '1', name: 'Костя', owner: true }, ops, plan, rates, users: [{ name: 'Костя', role: 'owner' }], code: 'demo42' };
    if (action === 'saveOps') {
      (data.ops || []).forEach((o) => {
        const i = ops.findIndex((x) => x.id === o.id);
        if (i < 0) ops.push(o); else ops[i] = o;
      });
      return { ok: true, saved: (data.ops || []).length, rates: [] };
    }
    return { ok: true };
  };
})();
