const fields = ['number', 'client', 'progress', 'responsible', 'equipment', 'product', 'service', 'carrier', 'date', 'operationStart', 'operationEnd', 'status'];
const filterKeys = [...fields.map((field) => `column_${field}`), 'sortBy', 'sortDirection'];
function columnFilters(where, query) {
  const conditions = [];
  for (const field of fields) {
    const value = String(query[`column_${field}`] || '').trim();
    if (!value) continue;
    if (field === 'progress') {
      const progress = Number(value);
      conditions.push({ progress: Number.isFinite(progress) ? progress : -1 });
    } else conditions.push({ [field]: { contains: value, mode: 'insensitive' } });
  }
  return { ...where, AND: [...(where.AND || []), ...conditions] };
}
function orderBy(query) {
  const field = fields.includes(query.sortBy) ? query.sortBy : 'date';
  return [{ [field]: query.sortDirection === 'asc' ? 'asc' : 'desc' }, { id: 'desc' }];
}
function jsonFilters(items, query) {
  const normalize = (value) => String(value ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return items.filter((item) => fields.every((field) => {
    const value = String(query[`column_${field}`] || '').trim();
    return !value || (field === 'progress' ? Number(item.progress || 0) === Number(value) : normalize(item[field]).includes(normalize(value)));
  }));
}
function compare(a, b, query) {
  const [sort] = orderBy(query);
  const field = Object.keys(sort)[0];
  const result = field === 'progress' ? Number(a[field] || 0) - Number(b[field] || 0)
    : String(a[field] || '').localeCompare(String(b[field] || ''), 'pt-BR', { numeric: true, sensitivity: 'base' });
  return (sort[field] === 'asc' ? result : -result) || String(b.id).localeCompare(String(a.id));
}
module.exports = { fields, filterKeys, columnFilters, orderBy, jsonFilters, compare };
