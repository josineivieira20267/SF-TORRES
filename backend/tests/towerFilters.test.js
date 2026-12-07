const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const tower = require('../src/utils/towerFilters');

test('tower combines column filters and sorts numerically before pagination', async () => {
  const items = Array.from({ length: 140 }, (_, i) => ({ id: String(i), client: i % 2 ? 'MICHELIN' : 'TCL', progress: i, date: '2026-12-07T10:00:00', responsible: 'João' }));
  const sandbox = { module: { exports: {} }, require: (name) => {
    if (name === 'nanoid') return {};
    if (name === '../db/jsonStore') return { readDb: async () => ({ workOrders: items }) };
    if (name === '../db/prisma') return { hasDatabaseUrl: false };
    throw new Error(name);
  } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/utils/crud'), 'utf8'), sandbox);
  const controller = sandbox.module.exports.createController('workOrders', [], 'workOrder', {
    filterKeys: tower.filterKeys, applyJsonFilters: tower.jsonFilters, sortJson: tower.compare
  });
  let response;
  await controller.list({ query: { column_client: 'mich', column_responsible: 'joao', sortBy: 'progress', sortDirection: 'asc', offset: '50', limit: '50' } }, { json: (value) => { response = value; } }, (error) => { throw error; });
  assert.equal(response.meta.total, 70);
  assert.equal(response.data.length, 20);
  assert.equal(response.data[0].progress, 101);
});

test('tower preserves existing restrictions and allows only known sort fields', () => {
  const where = tower.columnFilters({ AND: [{ responsible: 'leader' }], date: { gte: '2026-12-01' } }, { column_client: 'TCL', column_progress: '100', column_operationStart: '2026-12-07' });
  assert.equal(where.AND[0].responsible, 'leader');
  assert.equal(where.AND[1].client.contains, 'TCL');
  assert.equal(where.AND[2].progress, 100);
  assert.equal(where.AND[3].operationStart.contains, '2026-12-07');
  assert.deepEqual(tower.orderBy({ sortBy: 'unknown', sortDirection: 'invalid' }), [{ date: 'desc' }, { id: 'desc' }]);
  assert.equal(tower.jsonFilters([{ progress: 10 }, { progress: 100 }], { column_progress: '10' }).length, 1);
});

test('database pagination uses filtered count and requested column order', async () => {
  let find, count;
  const sandbox = { module: { exports: {} }, require: (name) => {
    if (name === 'nanoid' || name === '../db/jsonStore') return {};
    if (name === '../db/prisma') return { hasDatabaseUrl: true, prisma: { workOrder: {
      findMany: async (query) => { find = query; return []; },
      count: async (query) => { count = query; return 73; }
    } } };
    throw new Error(name);
  } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/utils/crud'), 'utf8'), sandbox);
  const controller = sandbox.module.exports.createController('workOrders', [], 'workOrder', {
    dateField: 'date', filterKeys: tower.filterKeys,
    applyPrismaWhere: tower.columnFilters, orderBy: tower.orderBy
  });
  let response;
  await controller.list({ query: { from: '2026-12-01', column_client: 'MICHELIN', sortBy: 'progress', sortDirection: 'asc', offset: '50', limit: '50' } }, { json: (value) => { response = value; } }, (error) => { throw error; });
  assert.equal(find.skip, 50);
  assert.equal(find.take, 50);
  assert.equal(find.orderBy[0].progress, 'asc');
  assert.equal(find.where.date.gte, '2026-12-01');
  assert.equal(find.where.AND[0].client.contains, 'MICHELIN');
  assert.equal(find.where, count.where);
  assert.equal(response.meta.total, 73);
});
