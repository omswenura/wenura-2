(function (root) {
  const limit = 20;
  const supports = category => !['battery', 'temperedglass'].includes(category);
  const textLimits = { model: 120, sku: 80, colour: 80, packaging: 160, notes: 500 };
  function validate(category, name, items) {
    if (!Array.isArray(items)) return 'Series items must be a list.';
    if (!items.length) return '';
    if (!supports(category)) return 'This workflow supports single products only.';
    if (!name?.trim()) return 'Enter a name for the product series.';
    if (items.length < 2 || items.length > limit) return 'A product series needs 2 to ' + limit + ' items.';
    for (const [index, item] of items.entries()) {
      if (!item || typeof item !== 'object' || Object.keys(item).length !== 7 ||
        Object.entries(textLimits).some(([key, max]) => typeof item[key] !== 'string' || item[key].length > max) ||
        !item.model.trim() || (item.quantity !== null && (!Number.isSafeInteger(item.quantity) || item.quantity <= 0)) ||
        (item.unit_price !== null && (!Number.isFinite(item.unit_price) || item.unit_price < 0 || item.unit_price >= 1e14))) {
        return 'Check the model, quantity, price and details for series item ' + (index + 1) + '.';
      }
    }
    return '';
  }
  const api = { limit, supports, validate };
  if (typeof module !== 'undefined') module.exports = api;
  else root.WenuraSeries = api;
})(globalThis);
