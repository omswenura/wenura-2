(function (root) {
  const limit = 20;
  const supports = category => !['battery', 'temperedglass'].includes(category);
  const textLimits = { model: 120, sku: 80, colour: 80, packaging: 160, notes: 500 };
  const itemId = (item, revision, position) => item.item_id || `${revision}:${position}`;
  const validItemId = value => typeof value === 'string' &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?::(?:[0-9]|1[0-9]))?$/i.test(value);
  const itemFields = [...Object.keys(textLimits), 'quantity', 'unit_price', 'item_id'];
  function validate(category, name, items) {
    if (!Array.isArray(items)) return 'Series items must be a list.';
    if (!items.length) return '';
    if (!supports(category)) return 'This workflow supports single products only.';
    if (!name?.trim()) return 'Enter a name for the product series.';
    if (items.length < 2 || items.length > limit) return 'A product series needs 2 to ' + limit + ' items.';
    const identities = new Set();
    for (const [index, item] of items.entries()) {
      if (!item || typeof item !== 'object' || Object.keys(item).some(key => !itemFields.includes(key)) ||
        Object.entries(textLimits).some(([key, max]) => typeof item[key] !== 'string' || item[key].length > max) ||
        !item.model.trim() || (item.quantity !== null && (!Number.isSafeInteger(item.quantity) || item.quantity <= 0)) ||
        (item.unit_price !== null && (!Number.isFinite(item.unit_price) || item.unit_price < 0 || item.unit_price >= 1e14)) ||
        (item.item_id !== undefined && (!validItemId(item.item_id) || identities.has(item.item_id)))) {
        return 'Check the model, quantity, price and details for series item ' + (index + 1) + '.';
      }
      if (item.item_id) identities.add(item.item_id);
    }
    return '';
  }
  const api = { limit, supports, validate, itemId };
  if (typeof module !== 'undefined') module.exports = api;
  else root.WenuraSeries = api;
})(globalThis);
