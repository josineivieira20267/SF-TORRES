const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createProductivityReport } = require('../src/utils/productivityReport');

function dashboard(prisma = {}, database = false, db = {}) {
  const routes = {};
  const router = { use() {}, get: (path, handler) => { routes[path] = handler; } };
  const sandbox = { module: { exports: {} }, require(name) {
    if (name === 'express') return { Router: () => router };
    if (name === '../middlewares/auth') return {};
    if (name === '../db/jsonStore') return { readDb: async () => db };
    if (name === '../db/prisma') return { prisma, hasDatabaseUrl: database };
    if (name === '../utils/productivityReport') return { createProductivityReport };
    if (name === '../utils/clientLabel') return require('../src/utils/clientLabel');
    throw new Error(name);
  } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/routes/dashboard'), 'utf8') + '\nmodule.exports = { normalize, specialBonusForEntry, rulesForAssignment, bonusDiscountFor, mergeProductivityRules };', sandbox);
  return { routes, helpers: sandbox.module.exports, rules: sandbox.module.exports.mergeProductivityRules() };
}

const baseOrder = { date: '2026-09-01T10:00:00', client: 'OUTRO', teamMembers: ['Ana'], teamRoles: { Ana: ['Batedores'] } };
const employees = [{ name: 'Ana', role: 'Batedor', team: 'Equipe' }];

test('dashboard presence rate uses daily attendance instead of OS or role assignments', async () => {
  const { routes } = dashboard({}, false, {
    workOrders: Array.from({ length: 20 }, (_, i) => ({ ...baseOrder, id: String(i), date: '2026-12-01T10:00:00', teamRoles: { Ana: ['Batedores', 'Apoio'] } })),
    employees,
    employeeAttendances: [
      ...Array.from({ length: 417 }, (_, i) => ({ employeeName: `Present ${i}`, date: '2026-12-01', status: 'Presente' })),
      ...Array.from({ length: 35 }, (_, i) => ({ employeeName: `Absent ${i}`, date: '2026-12-01', status: 'Falta' }))
    ]
  });
  let result;
  await routes['/summary']({ query: { month: '2026-12' } }, { json: (payload) => { result = payload.data; } }, (error) => { throw error; });
  assert.equal(result.productivityRate, 92.3);
  assert.equal(result.attendance.present, 417);
  assert.equal(result.attendance.absences, 35);
  assert.equal(result.attendance.total, 452);
  assert.equal(result.attendance.employeesWithAbsences, 35);
});

test('dashboard deduplicates employee-days, counts people separately and limits attendance to the month', async () => {
  const { routes } = dashboard({}, false, { employeeAttendances: [
    { employeeName: 'Ana', date: '2026-12-01', status: 'Falta' },
    { employeeName: 'Ana', date: '2026-12-01', status: 'Falta' },
    { employeeName: 'Ana', date: '2026-12-02', status: 'Falta' },
    { employeeName: 'Bia', date: '2026-12-01', status: 'Presente' },
    { employeeName: 'Bia', date: '2026-11-01', status: 'Falta' },
    { employeeName: 'Caio', date: '2026-12-01', status: '' }
  ] });
  let result;
  const res = { json: (payload) => { result = payload.data; } };
  const fail = (error) => { throw error; };
  await routes['/summary']({ query: { month: '2026-12' } }, res, fail);
  assert.equal(result.productivityRate, 33.3);
  assert.equal(result.attendance.absences, 2);
  assert.equal(result.attendance.total, 3);
  assert.equal(result.attendance.employeesWithAbsences, 1);
  await routes['/summary']({ query: { month: '2026-10' } }, res, fail);
  assert.equal(result.attendance.total, 0);
  assert.equal(result.productivityRate, 0);
});

test('Michelin extras receive standard criteria without reducing the regular team share', () => {
  const { helpers, rules } = dashboard();
  const report = createProductivityReport({ employees: [], absences: { extra: 1 }, rules, helpers, query: { details: 'true' } });
  report.add({ ...baseOrder, client: 'MICHELIN', equipment: 'CARRETA',
    teamMembers: ['Ana', 'Bia', 'Extra'], teamExtras: ['Extra'], teamRoles: { Extra: ['Bipador', 'Apoio'] } });
  const result = report.finish();
  assert.equal(result.rows.find((row) => row.name === 'Ana').total, 49.14 / 2);
  assert.equal(result.rows.find((row) => row.name === 'Bia').total, 49.14 / 2);
  assert.equal(result.rows.find((row) => row.name === 'Extra').total, (8 + 5) * 0.75);
  assert.equal(result.details.filter((row) => row.criterion === 'MICHELIN').length, 2);
});

test('extras use standard rates outside Michelin hours and when the entire team is extra', () => {
  const { helpers, rules } = dashboard();
  for (const date of ['2026-09-01T10:00:00', '2026-09-06T02:00:00']) {
    const report = createProductivityReport({ employees, absences: {}, rules, helpers, query: {} });
    report.add({ ...baseOrder, date, client: 'MICHELIN', teamExtras: ['Ana'] });
    assert.equal(report.finish().totals.bonus, 8);
  }
  const legacy = { ...baseOrder, client: 'MICHELIN' };
  assert.equal(helpers.specialBonusForEntry(legacy, 'Ana', {}, rules).share, 49.14);
  assert.equal(helpers.specialBonusForEntry({ ...legacy, client: 'DAIKIN', teamExtras: ['Ana'] }, 'Ana', {}, rules).share, 12);
});

test('saved percentages apply to monthly bonuses and OS details with four or more absences', () => {
  const { helpers } = dashboard();
  const rules = helpers.mergeProductivityRules({ absencePercentages: { 1: 90, 2: 65, 3: 40, 4: 20 } });
  for (const count of [4, 5, 10]) {
    const report = createProductivityReport({ employees, absences: { ana: count }, rules, helpers, query: { details: 'true' } });
    report.add({ ...baseOrder, id: '1', teamRoles: { Ana: ['Equipe PA', 'Batedores'] } });
    report.add({ ...baseOrder, id: '2', client: 'DAIKIN' });
    const result = report.finish();
    assert.equal(result.rows[0].factor, 0.2);
    assert.equal(result.totals.bonus, 30 + 1.6 + 12);
    assert.equal(result.details.find((item) => item.criterion === 'Batedores').payable, 1.6);
    assert.equal(result.details.find((item) => item.criterion === 'DAIKIN').payable, 12);
  }
  assert.equal(helpers.bonusDiscountFor(1, rules), 0.9);
  assert.equal(helpers.bonusDiscountFor(2, rules), 0.65);
  assert.equal(helpers.bonusDiscountFor(3, rules), 0.4);
  assert.equal(helpers.bonusDiscountFor(0, rules), 1);
});

test('legacy settings preserve defaults and explicit zero percentages', () => {
  const { helpers } = dashboard();
  const legacy = helpers.mergeProductivityRules({});
  assert.deepEqual([0, 1, 2, 3, 4, 8].map((n) => helpers.bonusDiscountFor(n, legacy)), [1, 0.75, 0.5, 0.25, 0, 0]);
  const custom = helpers.mergeProductivityRules({ absencePercentages: { 1: 0, 4: 100 } });
  assert.equal(helpers.bonusDiscountFor(1, custom), 0);
  assert.equal(helpers.bonusDiscountFor(4, custom), 1);
});

test('client variants share one option and include all matching orders without merging distinct clients', () => {
  const { helpers, rules } = dashboard();
  const report = createProductivityReport({ employees, absences: {}, rules, helpers, query: { client: 'SEMP TUCUNARÉ' } });
  ['SEMP TUCUNARÉ ', 'semp  tucunare', 'SEMP\u00a0TUCUNARE\u0301', 'SEMP TUCUNARÉ\u200b', 'SEMP HINES'].forEach((client, i) => report.add({ ...baseOrder, id: String(i), client }));
  const result = report.finish();
  assert.equal(result.totals.orders, 4);
  assert.equal(result.totals.bonus, 32);
  assert.equal(result.options.clients.length, 2);
});

test('aggregates 720 orders while returning only the requested 50 details', () => {
  const { helpers, rules } = dashboard();
  const report = createProductivityReport({ employees, absences: { ana: 1 }, rules, helpers, query: { details: 'true', detailOffset: '650' } });
  for (let i = 0; i < 720; i++) report.add({ ...baseOrder, id: String(i), number: `09-${i}` });
  const result = report.finish();
  assert.equal(result.totals.orders, 720);
  assert.equal(result.totals.entries, 720);
  assert.equal(result.totals.bonus, 720 * 8 * 0.75);
  assert.equal(result.rows[0].os, 720);
  assert.equal(result.details.length, 50);
  assert.equal(result.details[0].number, '09-650');
  assert.equal(result.details[0].payable, 6);
});

test('preserves multi-criterion, monthly, Michelin and Daikin calculations', () => {
  const { helpers, rules } = dashboard();
  const report = createProductivityReport({ employees, absences: { ana: 2 }, rules, helpers, query: {} });
  report.add({ ...baseOrder, id: '1', teamRoles: { Ana: ['Equipe PA', 'Batedores', 'Apoio'] } });
  report.add({ ...baseOrder, id: '2', teamRoles: { Ana: ['Equipe PA'] } });
  report.add({ ...baseOrder, id: '3', client: 'MICHELIN', equipment: 'CAMINHÃO' });
  report.add({ ...baseOrder, id: '4', client: 'DAIKIN' });
  const result = report.finish();
  assert.equal(result.rows[0].os, 4);
  assert.equal(result.rows[0].present, 6);
  assert.equal(result.totals.bonus, 75 + 6.5 + 28.09 + 12);
  assert.equal(result.details.length, 0);
});

test('filters old OS and paginates employees without truncating totals or options', () => {
  const { helpers, rules } = dashboard();
  const make = (query) => createProductivityReport({ employees: [], absences: {}, rules, helpers, query });
  const report = make({ offset: '50' });
  const searched = make({ q: '09-08', client: 'MICHELIN', criterion: 'MICHELIN' });
  for (let i = 0; i < 120; i++) {
    const order = { ...baseOrder, id: String(i), number: i === 0 ? '09-08' : `09-${i + 100}`, client: 'MICHELIN', teamMembers: [`Pessoa ${i}`] };
    report.add(order); searched.add(order);
  }
  assert.equal(report.finish().rows.length, 50);
  assert.equal(report.finish().totals.employees, 120);
  assert.equal(searched.finish().totals.orders, 1);
  assert.equal(searched.finish().options.employees.length, 120);
});

test('database endpoint traverses every batch and preserves leader restrictions', async () => {
  const orders = Array.from({ length: 1205 }, (_, i) => ({ ...baseOrder, id: String(i), number: `OS-${i}` }));
  const queries = [];
  const { routes } = dashboard({
    employee: { findMany: async () => employees },
    setting: { findUnique: async () => null },
    employeeAttendance: { findMany: async () => [] },
    workOrder: { findMany: async (query) => {
      queries.push(query);
      const start = query.cursor ? Number(query.cursor.id) + 1 : 0;
      return orders.slice(start, start + query.take);
    } }
  }, true);
  let result;
  await routes['/productivity']({ query: { from: '2026-09-01', to: '2026-09-30', details: 'true', detailOffset: '1200' }, user: { role: 'Líder', name: 'Ana' } }, { json: (payload) => { result = payload.data; } }, (error) => { throw error; });
  assert.equal(queries.length, 3);
  assert.equal(result.totals.orders, 1205);
  assert.equal(result.details.length, 5);
  assert.equal(result.totals.bonus, 1205 * 8);
  assert.ok(queries.every((query) => query.take === 500 && query.where.AND[0].OR[0].responsible.contains === 'Ana'));
  assert.equal(queries[0].where.date.gte, '2026-09-01T00:00:00');
});

test('JSON endpoint restricts the period and includes legacy absence discounts', async () => {
  const { routes } = dashboard({}, false, {
    employees, workOrders: [{ ...baseOrder, id: '1' }, { ...baseOrder, id: '2', date: '2026-08-01T10:00:00' }],
    settings: [{ key: 'leaderAttendance:2026-09-01', value: { attendance: { Ana: { status: 'Falta' } } } }]
  });
  let result;
  await routes['/productivity']({ query: { from: '2026-09-01', to: '2026-09-30' }, user: { role: 'Administrador' } }, { json: (payload) => { result = payload.data; } }, (error) => { throw error; });
  assert.equal(result.totals.orders, 1);
  assert.equal(result.totals.absences, 1);
  assert.equal(result.totals.bonus, 6);
});
