const $ = id => document.getElementById(id);
const state = { records: [], active: null, workflowFilter: 'all', view: 'dashboard' };
const esc = value => String(value ?? '').replace(/[&<>'"]/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[char]));
const current = () => state.records.find(record => record.id === state.active) || null;
const template = id => Workflow.templates[id];
const packagingStyles = ['Normal style', 'Gift book style', 'Book magnet style'];
const batteryCapacityFields = new Set([
  'spec_case_battery', 'spec_bud_battery', 'spec_battery', 'spec_capacity', 'spec_energy_density'
]);
const stickerStepLabel = 'Calculate stickers at order quantity × 1.04, rounded up';

function formatBatteryCapacity(value) {
  const amount = value.trim().match(/^(\d+(?:[ ,.]\d+)*)(?:\s*mAh)?$/i)?.[1];
  return amount && amount.length <= 156 ? `${amount} mAh` : value;
}

function stickerEstimate(orderQuantity, itemQuantities = []) {
  const wholeUnits = quantity => Number.isSafeInteger(quantity) && quantity > 0 ? BigInt(quantity) : null;
  const orderUnits = wholeUnits(orderQuantity);
  const itemUnits = itemQuantities.map(wholeUnits);
  const recorded = itemUnits.reduce((sum, quantity) => sum + (quantity ?? 0n), 0n);
  const missing = itemUnits.filter(quantity => quantity === null).length;
  const series = itemUnits.length > 0;
  const fromItems = series && missing === 0;
  const total = fromItems ? recorded : orderUnits;
  if (total === null || (series && missing > 0 && total < recorded + BigInt(missing))) {
    return series
      ? 'Enter the total series quantity or the quantity for every item to calculate stickers.'
      : 'Enter the order quantity to calculate stickers.';
  }
  // 4% equals one extra sticker per 25 units. Round the allowance up once.
  const stickers = total + (total + 24n) / 25n;
  const basis = fromItems ? 'total series units' : series ? 'series PO units' : 'order units';
  return `${stickers.toLocaleString()} warranty stickers for ${total.toLocaleString()} ${basis}.`;
}

function progress(record) {
  const flow = record.workflow || template(record.template);
  const remaining = flow.steps.filter(step => !record.done[step.id]);
  return { flow, remaining, done: flow.steps.length - remaining.length, next: remaining[0] };
}

// Allow model codes with separators and short variant suffixes such as X45 PRO.
function validModelCode(value) {
  return /^(?:[a-z]{1,5} +)?[a-z]*[._/-]*[0-9][a-z0-9._+()/-]*(?: +(?:pro|max|plus|mini|lite|ultra|se|gen *[0-9]+|[0-9]+))*$/i.test(value.trim());
}
const modelHint = 'Enter only the model number, such as AC10 or X45 PRO.';

const cableConnectors = ['USB-C','Lightning','Micro-USB','Type-C to Type-C','Type-C to Lightning','Other'];
const cableKeys = ['spec_electrical', 'spec_connectors'];
function cableValue(record, key, id) {
  const value = record?.[key];
  return typeof value === 'string' ? value : value?.[id] || '';
}

function seriesItemRow(item = {}, itemId = crypto.randomUUID(), source) {
  const id = item.item_id || itemId;
  const connector = cableValue(source, 'spec_connectors', id);
  return `<fieldset class="series-item" data-item-id="${esc(itemId)}"><legend>Series item</legend><div class="spec-grid">
    <label>Model number<input data-item-field="model" autocomplete="off" spellcheck="false" placeholder="e.g. AC10" maxlength="120" required value="${esc(item.model)}"></label>
    <label>Wattage / amperage / voltage<input data-item-field="spec_electrical" maxlength="160" placeholder="e.g. 60W · 3A · 20V" value="${esc(cableValue(source, 'spec_electrical', id))}"></label>
    <label>Connector combination<select data-item-field="spec_connectors"><option value="">Select…</option>${cableConnectors.map(option => `<option ${connector === option ? 'selected' : ''}>${option}</option>`).join('')}</select></label>
    <label>SKU / product code<input data-item-field="sku" maxlength="80" value="${esc(item.sku)}"></label>
    <label>Colour / finish<input data-item-field="colour" maxlength="80" value="${esc(item.colour)}"></label>
    <label>Item quantity<input type="number" data-item-field="quantity" min="1" step="1" value="${esc(item.quantity)}"></label>
    <label>Item unit price<input type="number" data-item-field="unit_price" min="0" step="0.01" value="${esc(item.unit_price)}"></label>
    <label>Item packaging<input data-item-field="packaging" maxlength="160" value="${esc(item.packaging)}"></label>
    <label class="wide-field">Item notes<textarea data-item-field="notes" maxlength="500">${esc(item.notes)}</textarea></label>
  </div><button type="button" class="secondary" data-remove-series-item>Remove item</button></fieldset>`;
}

function bindSeriesForm(form, category, record) {
  const mode = form.querySelector('#seriesMode');
  const modeLabel = form.querySelector('#seriesModeLabel');
  const section = form.querySelector('#seriesSetup');
  const list = form.querySelector('#seriesItems');
  const nameLabel = form.querySelector('#orderNameLabel');
  const addButton = form.querySelector('#addSeriesItem');
  const copyDetails = form.querySelector('#copySeriesDetails');
  const copied = new WeakSet();
  const edited = new WeakSet();
  let selectedCategory = category;
  function fillSharedDetails() {
    if (!copyDetails.checked) return;
    const [first, ...otherRows] = list.children;
    const source = Object.fromEntries([...first.querySelectorAll('[data-item-field]')].map(input =>
      [input.dataset.itemField, input.value]));
    for (const row of otherRows) {
      for (const input of row.querySelectorAll('[data-item-field]')) {
        const key = input.dataset.itemField;
        if (input.disabled || key === 'model' || edited.has(input) || (input.value && !copied.has(input))) continue;
        input.value = source[key];
        copied.add(input);
      }
    }
  }
  function syncCableFields() {
    const cable = selectedCategory === 'cable' && mode.value === 'series';
    function toggle(input, visible) {
      input.disabled = !visible;
      input.closest('label').hidden = !visible;
    }
    for (const key of cableKeys) {
      const shared = form.elements[key];
      if (shared) toggle(shared, !cable);
      for (const input of list.querySelectorAll('[data-item-field="' + key + '"]')) {
        if (cable && input.disabled && !input.value && shared?.value && !edited.has(input)) input.value = shared.value;
        toggle(input, cable);
      }
    }
    for (const input of list.querySelectorAll('[data-item-field="sku"],[data-item-field="packaging"]')) toggle(input, !cable && !(selectedCategory === 'others' && input.dataset.itemField === 'packaging'));
  }
  function updateRows() {
    syncCableFields();
    const rows = [...list.children];
    rows.forEach((row, index) => {
      row.querySelector('legend').textContent = `Item ${index + 1}`;
      row.querySelector('[data-remove-series-item]').disabled = rows.length <= 2;
    });
    addButton.disabled = rows.length >= WenuraSeries.limit;
  }
  function update(nextCategory) {
    selectedCategory = nextCategory;
    const allowed = WenuraSeries.supports(nextCategory);
    const isSeries = allowed && mode.value === 'series';
    modeLabel.hidden = !allowed;
    section.hidden = !isSeries;
    section.disabled = !isSeries;
    syncCableFields();
    form.elements.poModelCode.required = true;
    form.elements.poModelCode.setCustomValidity('');
    nameLabel.textContent = isSeries ? 'Series name (required)' : 'Model number (required)';
    form.elements.poModelCode.placeholder = isSeries ? 'e.g. AC Travel Series' : 'e.g. AC10';
  }
  function add(item, id) {
    list.insertAdjacentHTML('beforeend', seriesItemRow(item, id, item ? record : null));
    updateRows();
    fillSharedDetails();
  }
  const items = record?.series_items || [];
  if (items.length) items.forEach((item, index) => add(item, WenuraSeries.itemId(item, record.series_revision, index)));
  else { add(); add(); }
  mode.addEventListener('change', () => update(selectedCategory));
  copyDetails.addEventListener('change', fillSharedDetails);
  list.addEventListener('input', event => {
    if (!event.target.matches('[data-item-field]')) return;
    if (list.firstElementChild.contains(event.target)) fillSharedDetails();
    else edited.add(event.target);
  });
  addButton.onclick = () => {
    add();
    list.lastElementChild.querySelector('input').focus();
  };
  list.addEventListener('click', event => {
    if (!event.target.matches('[data-remove-series-item]') || list.children.length <= 2) return;
    event.target.closest('.series-item').remove();
    updateRows();
    fillSharedDetails();
    addButton.focus();
  });
  update(category);
  return {
    update,
    updateRows,
    read() {
      if (section.disabled) return [];
      return [...list.children].map(row => ({
        item_id: row.dataset.itemId,
        ...Object.fromEntries([...row.querySelectorAll('[data-item-field]')].filter(input => !cableKeys.includes(input.dataset.itemField)).map(input => [
          input.dataset.itemField, input.type === 'number' ? (input.value === '' ? null : input.valueAsNumber) : input.value.trim()
        ]))
      }));
    }
  };
}

function seriesSummary(record) {
  const items = record.series_items || [];
  if (!items.length) return '';
  const cable = record.template === 'cable';
  const withQuantity = items.filter(item => item.quantity !== null);
  const subtotal = withQuantity.reduce((sum, item) => sum + item.quantity, 0);
  const { packaging, pending } = productCharges(record, record);
  const costLabel = record.template === 'tws' ? 'Packaging &amp; casing per unit' : 'Packaging per unit';
  const hasCost = productCostFields(record).some(([key]) => unitCost(record[key], record.currency) !== null);
  const packagingCell = hasCost
    ? `<strong>${displayUnitCost(record, packaging)}</strong>${pending.length ? '<small>Partial total</small>' : ''}`
    : 'Not entered';
  return `<section class="panel series-summary" id="seriesSummary"><h2>Series items</h2>
    <p>${items.length} items share this PO and workflow.${withQuantity.length ?
      ` ${withQuantity.length === items.length ? 'Total item quantity' : 'Quantity recorded so far'}: ${subtotal.toLocaleString()}.` : ''}</p>
    <div class="series-table"><table><thead><tr><th>Model</th>${cable ? '<th>Wattage / amperage / voltage</th><th>Connector combination</th>' : '<th>SKU</th>'}<th>Colour</th><th>Quantity</th><th>Base unit price</th>${record.template === 'others' ? '' : '<th>' + costLabel + '</th>'}<th>Full cost per unit</th><th>Notes</th></tr></thead>
    <tbody>${items.map(item => {
      const base = modelUnitCost(record, item);
      return `<tr><th scope="row">${esc(item.model)}</th>${cable ? cableKeys.map(key => `<td>${esc(cableValue(record, key, item.item_id) || '—')}</td>`).join('') : `<td>${esc(item.sku || '—')}</td>`}<td>${esc(item.colour || '—')}</td>
      <td>${esc(item.quantity ?? '—')}</td><td>${base === null ? '—' : displayUnitCost(record, base)}</td>
      ${record.template === 'others' ? '' : `<td class="series-unit-cost">${packagingCell}${!cable && item.packaging ? `<small>${esc(item.packaging)}</small>` : ''}</td>`}
      <td class="series-unit-cost">${base === null ? 'Base price needed' : `<strong>${displayUnitCost(record, base + packaging)}</strong>${pending.length ? '<small>Partial total</small>' : ''}`}</td>
      <td>${esc(item.notes || '—')}</td></tr>`;
    }).join('')}</tbody></table></div></section>`;
}

function documentTargets(record) {
  return (record.series_items || []).map((item, position) => ({
    ref: WenuraSeries.itemId(item, record.series_revision, position),
    revision: record.series_revision,
    position,
    model: item.model,
    label: item.model + (item.sku ? ' · ' + item.sku : '') + ` (Item ${position + 1})`
  }));
}

const packingInvoicePrefix = '[Packing invoice] ';
const isPackingInvoice = file => file.category === 'invoice' && file.original_name?.startsWith(packingInvoicePrefix);
const documentTypeLabel = (record, file) => isPackingInvoice(file) ? 'Packing invoice' : record.workflow?.document_types?.[file.category] || file.category;

function packingInvoicePanel(record) {
  const targets = documentTargets(record);
  const label = (name, target) => esc((target?.model ? target.model + ' · ' : targets.length ? 'Shared · ' : '') + name.slice(packingInvoicePrefix.length));
  const saved = (record.attachments || []).filter(isPackingInvoice).map(file =>
    `<li>${label(file.original_name, file.series_item)} ${viewDocumentButton(record, file)}
      <button type="button" class="secondary" data-document-download="${esc(file.id)}" ${Workspace.connected ? '' : 'disabled'}>Download</button></li>`);
  const pending = Workspace.queued(record.id).filter(item => item.kind === 'document' &&
    item.command.category === 'invoice' && item.command.name.startsWith(packingInvoicePrefix))
    .map(({command}) => `<li>${label(command.name, command.series_item)} · Pending sync</li>`);
  return `<section class="document-panel"><h4>Packing invoice</h4>
    <p>Private · Up to 10 MiB per file · Also available in Product documents</p>
    ${targets.length ? `<label for="packingTarget">Upload for</label><select id="packingTarget">
      <option value="">Entire series</option>${targets.map(t => `<option value="${esc(t.ref)}">${esc(t.label)}</option>`).join('')}</select>` : ''}
    <label for="packingFiles">Choose packing invoice files</label><input type="file" id="packingFiles" multiple>
    <button type="button" class="primary" data-action="upload-packing" ${Workspace.canQueue ? '' : 'disabled'}>${Workspace.connected ? 'Upload' : 'Queue'} packing invoice</button>
    <ul>${saved.concat(pending).join('')}</ul></section>`;
}

function viewDocumentButton(record, file) {
  return `<button type="button" class="secondary" data-document-view="${esc(file.id)}" data-document-order="${esc(record.id)}"
    aria-label="View ${esc(file.original_name)}" ${Workspace.connected ? '' : 'disabled'}>View</button>`;
}

const shipmentWarehouses = ['Sri Lanka', 'UAE', 'Nansha'];
function splitShipmentFields(types) {
  if (!types.invoice || !types['packing-list']) return '';
  return `<div id="shipmentFiles" hidden>
    <p>Choose any available files. Each saved filename will include its warehouse and document type. You can add the rest later.</p>
    ${shipmentWarehouses.map(warehouse => `<fieldset class="series-item"><legend>${warehouse}</legend>
      <div class="spec-grid">${['invoice','packing-list'].map(category => `<label>${esc(types[category])}
        <input type="file" data-warehouse="${warehouse}" data-category="${category}" aria-label="${warehouse} ${esc(types[category])}">
      </label>`).join('')}</div></fieldset>`).join('')}
  </div>`;
}

function documentPanel(record) {
  const types = record.workflow.document_types;
  const splitFields = splitShipmentFields(types);
  const queued = Workspace.queued(record.id).filter(item => item.kind === 'document');
  const targets = documentTargets(record);
  const groups = new Map([['', { label: 'Shared series files', rows: [] }],
    ...targets.map(target => [target.ref, { label: target.label, rows: [] }])]);
  function addFile(target, row) {
    const key = target?.ref || '';
    if (!groups.has(key)) groups.set(key, { label: target.model + ' (previous series item)', rows: [] });
    groups.get(key).rows.push(row);
  }
  for (const file of record.attachments || []) addFile(file.series_item, `<li><strong>${esc(documentTypeLabel(record, file))}</strong> · ${esc(file.original_name)}
    ${viewDocumentButton(record, file)}
    <button type="button" class="secondary" data-document-download="${esc(file.id)}" ${Workspace.connected ? '' : 'disabled'}>Download</button>
    <button type="button" class="secondary" data-document-remove="${esc(file.id)}" ${Workspace.connected ? '' : 'disabled'}>Remove</button></li>`);
  for (const item of queued) addFile(item.command.series_item, `<li>${esc(item.command.name)} · Pending sync</li>`);
  const grouped = targets.length || groups.size > 1;
  if (!targets.length) groups.get('').label = 'Shared order files';
  return `<section class="panel document-panel"><h2>Product documents</h2>
    <p>Private documents · Maximum 10 MiB per file</p>
    ${targets.length ? `<label for="documentTarget">Upload for</label><select id="documentTarget">
      <option value="">Shared series files</option>${targets.map(target => `<option value="${esc(target.ref)}">${esc(target.label)}</option>`).join('')}
    </select>` : ''}
    ${splitFields ? `<label for="uploadMode">Upload mode</label><select id="uploadMode">
      <option value="standard">Standard upload</option>
      <option value="split">Split shipment — invoices and packing lists</option></select>` : ''}
    <div id="standardFiles"><label for="documentType">Document type</label>
    <select id="documentType">${Object.entries(types).map(([id, label]) => `<option value="${esc(id)}">${esc(label)}</option>`).join('')}</select>
    <label for="documentFiles">Choose files</label><input id="documentFiles" type="file" multiple></div>
    ${splitFields}
    <button type="button" class="primary" data-action="upload-documents" ${Workspace.canQueue ? '' : 'disabled'}>${Workspace.connected ? 'Upload files' : 'Queue files'}</button>
    ${[...groups.values()].filter(group => group.rows.length).map(group => `<div class="document-group">
      ${grouped ? `<h3>${esc(group.label)}</h3>` : ''}<ul>${group.rows.join('')}</ul></div>`).join('')}</section>`;
}
function selectField(record,name,label,options){
  return `<label>${label}<select name="${name}"><option value="">Select…</option>${options.map(option=>`<option ${record?.[name]===option?'selected':''}>${option}</option>`).join('')}</select></label>`;
}
function textField(record,name,label,placeholder=''){
  const saved = record?.[name] || '';
  const value = batteryCapacityFields.has(name) ? formatBatteryCapacity(saved) : saved;
  return `<label>${label}<input name="${name}" value="${esc(value)}" maxlength="160" placeholder="${placeholder}"></label>`;
}
function packagingSelections(record){
  return `<div class="packaging-selections" id="packagingSelections"><h3>Packaging selections</h3><p>Selection changes save automatically.</p><div class="spec-grid">
    ${selectField(record,'packaging_design','Packaging design',['Supplier-designed','Own-brand','PACKING SHOP','To confirm'])}
    ${selectField(record,'packaging_weight','Paper weight',['350g','375g','400g','450g','700g','725g','750g','To confirm'])}
    ${selectField(record,'packaging_paper','Paper / finish',['Glossy','Matte','Vietnam paper','Silver paper','Other','To confirm'])}
    ${selectField(record,'packaging_uv','UV finish',['Yes','No','To confirm'])}
    ${selectField(record,'packaging_embossing','Embossing',['Yes','No','To confirm'])}
    ${selectField(record,'packaging_printing','Printing',['Pantone','CMYK','Other','To confirm'])}
    ${selectField(record,'packaging_hook','Plastic hook',['OMS red','EXPERT blue','Not applicable','To confirm'])}
    ${selectField(record,'packaging_quote_comparison','Like-for-like quotation comparison',['Completed','Not yet completed','Not applicable'])}
    ${textField(record,'packaging_quote_details','Quotation comparison details','Prices, supplier and reference')}
  </div></div>`;
}

const packagingCostFields = [
  ['packaging_package_cost', 'Packing cost'],
  ['packaging_uv_cost', 'UV coating'],
  ['packaging_hook_cost', 'Hooks'],
  ['packaging_lamination_cost', 'Lamination'],
  ['packaging_individual_cost', 'Individual packaging'],
  ['packaging_manual_cost', 'User manual']
];

function productCostFields(record) {
  if (record.template === 'others') return [];
  return record.template === 'tws'
    ? [...packagingCostFields, ['spec_silicone_cover_price', 'Silicone casing']]
    : packagingCostFields;
}

function unitCost(value, currency) {
  let text = String(value ?? '').trim().replace(/\s+per\s+(unit|product|piece|pc)$/i, '');
  if (currency === 'USD') text = text.replace(/^\$\s*/, '');
  text = text.replace(/(^|\s)\.(?=\d)/g, (_, spacing) => `${spacing}0.`);
  const match = text.match(/^(?:([a-z]+)\s+)?(\d{1,14}|\d{1,3}(?:,\d{3}){1,4})(?:\.(\d{1,4}))?(?:\s+([a-z]+))?$/i);
  if (!match || [match[1], match[4]].some(code => code && code.toUpperCase() !== currency.toUpperCase())) return null;
  return BigInt(match[2].replaceAll(',', '')) * 10000n + BigInt((match[3] || '').padEnd(4, '0'));
}

function costAmount(amount) {
  const decimals = String(amount % 10000n).padStart(4, '0').replace(/0{1,2}$/, '');
  return `${amount / 10000n}.${decimals}`;
}

function productCharges(record, values) {
  const charges = productCostFields(record).map(([key, label]) => {
    const value = String(values[key] ?? '').trim();
    const applicable = key !== 'spec_silicone_cover_price' || record.spec_silicone_cover_included !== 'No';
    return { label, amount: value ? unitCost(value, record.currency) : applicable ? null : 0n, invalid: Boolean(value) };
  });
  return {
    pending: charges.filter(charge => charge.amount === null),
    packaging: charges.reduce((total, charge) => total + (charge.amount ?? 0n), 0n)
  };
}

const modelUnitCost = (record, item) => unitCost(item.unit_price ?? record.unitPrice, record.currency);
const displayUnitCost = (record, cost) => `${esc(record.currency)} ${costAmount(cost)}`;

function fullCostSummary(record, values) {
  const { packaging, pending } = productCharges(record, values);
  const invalid = pending.filter(charge => charge.invalid);
  const items = record.series_items?.length ? record.series_items : [{ model: record.name }];
  return `<p>Entered ${record.template === 'tws' ? 'packaging and casing' : 'packaging'} per unit <strong>${displayUnitCost(record, packaging)}</strong></p>
    ${pending.length ? '<p><strong>Partial total</strong> · Some charges are unconfirmed. Enter 0 for any that do not apply.</p>' : ''}
    ${invalid.length ? `<p>Check the per-unit amounts for ${esc(invalid.map(charge => charge.label.toLowerCase()).join(', '))}.</p>` : ''}
    <ul>${items.map(item => {
      const price = modelUnitCost(record, item);
      return `<li>${item.model ? `<span>${esc(item.model)}</span> ` : ''}<strong>${price === null ? 'Product unit price needed' : displayUnitCost(record, price + packaging)}</strong>
        ${price === null ? '' : `<small>Base unit price ${displayUnitCost(record, price)}</small>`}</li>`;
    }).join('')}</ul>`;
}

function packagingCosts(record) {
  return `<section class="product-cost" id="productCosts"><h4>Product cost breakdown</h4>
    <p>Enter each charge per product in ${esc(record.currency)}. Use 0 when a charge does not apply or is included in another line.</p>
    <form id="packagingCostForm" data-currency="${esc(record.currency)}"><div class="spec-grid">${productCostFields(record).map(([key, label]) =>
      `<label>${label}<input name="${key}" inputmode="decimal" maxlength="40" value="${esc(record[key])}" placeholder="e.g. 0.025"></label>`).join('')}</div>
      <p id="packagingCostStatus" role="status" hidden></p>
      <button type="submit" class="secondary" ${Workspace.connected ? '' : 'disabled'}>Save product costs</button>
    </form>
    <div class="full-product-cost"><h4>Full cost per unit</h4><div id="fullCostSummary" aria-live="polite">${fullCostSummary(record, record)}</div></div>
  </section>`;
}
function technicalFields(templateId,record){
  const fields={
    charger:[
      textField(record,'spec_wattage','Wattage','e.g. 65W'),
      textField(record,'spec_ports','Ports','e.g. USB-C + USB-A'),
      textField(record,'spec_protocols','Charging protocols','e.g. PD, QC'),
      selectField(record,'spec_cable_included','Cable included?',['Yes','No']),
      textField(record,'spec_certifications','Certifications','e.g. CE, RoHS')
    ],
    cable:[
      selectField(record,'spec_material','Cable material',['TPE','PVC','Braided nylon/polyester','Silicone','Other']),
      selectField(record,'spec_conductor','Conductor material',['Pure copper','Copper alloy','Aluminum-plated','Other']),
      textField({spec_electrical:cableValue(record, 'spec_electrical')},'spec_electrical','Wattage / amperage / voltage','e.g. 60W · 3A · 20V'),
      selectField(record,'spec_length','Length',['1m','2m','3m','Other']),
      selectField(record,'spec_connectors','Connector combination',cableConnectors)
    ],
    tws:[
      selectField(record,'spec_product_type','Product type',['TWS','OWS']),
      textField(record,'spec_chip','Chip used (supplier-provided)','Manufacturer and chip model'),
      `<label id="twsBudField">TWS bud configuration<select name="spec_tws_bud_configuration"><option value="">Select…</option>${['WITH BUDS','WITHOUT BUDS'].map(option=>`<option ${record?.spec_tws_bud_configuration===option?'selected':''}>${option}</option>`).join('')}</select></label>`,
      selectField(record,'spec_silicone_cover_included','Silicone cover included?',['Yes','No','To confirm']),
      textField(record,'spec_silicone_cover_colours','Silicone cover colours','Available colours'),
      selectField(record,'spec_hook_included','Hook included?',['Yes','No','To confirm']),
      selectField(record,'spec_anc','ANC',['Included','Not included','To confirm']),
      selectField(record,'spec_enc','ENC',['Included','Not included','To confirm']),
      textField(record,'spec_case_battery','Charging-case battery capacity','e.g. 500 mAh'),
      textField(record,'spec_bud_battery','Individual bud battery capacity','e.g. 40 mAh'),
      selectField(record,'spec_finish','Surface finish',['Oil-painted / glossy','Matte','Other']),
      selectField(record,'spec_tdra_destination','UAE TDRA requirement',['UAE — TDRA required','Not UAE','To confirm'])
    ],
    neckband:[
      textField(record,'spec_battery','Battery capacity in casing','e.g. 300 mAh'),
      selectField(record,'spec_voice_change','Voice-changing feature',['Included','Not included','To confirm']),
      selectField(record,'spec_karaoke','Karaoke mode',['Included','Not included','To confirm']),
      selectField(record,'spec_gaming','Gaming mode',['Included','Not included','To confirm']),
      textField(record,'spec_microphone','Microphone details','Type, quality or supplier description'),
      selectField(record,'spec_magnetic','Magnetic on/off',['Included','Not included','To confirm']),
      selectField(record,'spec_touch','Touch sensors',['Included','Not included','To confirm']),
      textField(record,'spec_talk_time','Talk time','e.g. 20 hours')
    ],
    powerbank:[
      textField(record,'spec_cell','Battery cells and matching','e.g. branded 18650 cells, matched batch'),
      selectField(record,'spec_protection','Charging / protection circuitry',['BMS','PCM','Dedicated power-bank board','To confirm']),
      textField(record,'spec_capacity','Rated vs. real output capacity','e.g. rated 10,000 mAh · tested 6,200 mAh'),
      textField(record,'spec_connections','Wiring / connection method','Rated wire gauge or nickel strips'),
      textField(record,'spec_insulation','Terminal and solder insulation','Rings, tape or heat-shrink tubing'),
      textField(record,'spec_safety_certifications','Safety certifications','e.g. CE, RoHS, UN38.3'),
      selectField(record,'spec_airport_restriction','Airport transport restriction',['Cleared with documents','Restriction risk — investigate','To confirm'])
    ],
    wiredheadset:[
      textField(record,'spec_housing_headband','Housing and headband construction','Plastic housing, metal reinforcement, materials'),
      textField(record,'spec_controls_strain_relief','Controls and strain relief','Volume wheel, mute switch, quick disconnect and cable reinforcement'),
      selectField(record,'spec_plug_type','Plug type',['3.5 mm TRRS','USB-C','USB-A','6.3 mm','Other']),
      selectField(record,'spec_bud_configuration','Configuration',['With buds','Without buds','To confirm']),
      textField(record,'spec_safety_standards','Safety and technical standards','Supplier confirmation or certifications')
    ],
    battery:[
      textField(record,'spec_energy_density','Energy density and capacity','mAh, Wh, cell type and dimensions'),
      selectField(record,'spec_cell_technology','Cell technology',['Silicon-carbon anode','High-density pouch cell','Other','To confirm']),
      selectField(record,'spec_protection_circuit','Safety / protection circuitry',['BMS','PCM','BMS + PCM','To confirm']),
      textField(record,'spec_safety_controls','Safety controls','Separators, overcharge cutoff, temperature cutoff'),
      textField(record,'spec_cycle_life','Cycle life and capacity retention','e.g. ≥80% after 500 cycles'),
      textField(record,'spec_supplier_safety','Supplier safety confirmation','Standards, test reports or certifications')
    ],
    others:[
      textField(record,'spec_kind','Product type','e.g. Key tag or desk stand'),
      textField(record,'spec_material','Materials and finish'),
      textField(record,'spec_dimensions','Dimensions and weight'),
      textField(record,'spec_colours','Colours and variants'),
      textField(record,'spec_features','Features and performance'),
      textField(record,'spec_accessories','Included accessories'),
      textField(record,'spec_certifications','Certifications and test requirements'),
      textField(record,'spec_requirements','Other supplier requirements')
    ],
    temperedglass:[
      selectField(record,'spec_glass_type','Glass type',['Clear / standard (2.5D)','Full-coverage / curved (3D, 5D, 9D, edge-to-edge)','UV glue (LOCA)','Privacy','Matte / anti-glare','Anti-blue light','Other']),
      textField(record,'spec_adhesive_thickness','Adhesive glue thickness','Supplier specification'),
      textField(record,'spec_coating_difference','Electroplating vs spray coating','Supplier explanation'),
      selectField(record,'spec_packing_format','Supplier packing format',['Pack of 10','Individually wrapped','Individual box','Other','To confirm']),
      textField(record,'spec_quote','Supplier quotation','Price, currency and packing format')
    ],
    backcoverglass:[
      textField(record,'spec_colours','Available colours','List confirmed colours'),
      selectField(record,'spec_fabric_lining','Internal fabric lining',['Included','Not included','To confirm']),
      textField(record,'spec_fabric_lining_cost','Internal fabric lining cost','Enter price or supplier quotation'),
      selectField(record,'spec_material_type','Material type',['TPU','Silicone','Other']),
      selectField(record,'spec_magsafe','MagSafe compatibility',['Compatible','Not compatible','To confirm']),
      selectField(record,'spec_target_design','Target design',['Men','Women','Unisex','To confirm']),
      textField(record,'spec_model_quantities','Phone-model quantities','e.g. iPhone 15 — 200; Galaxy S24 — 150')
    ]
  };
  return fields[templateId]||[];
}
function setHeader(){
  const record=current();
  $('recordTitle').textContent=record?(record.name||`New ${template(record.template).title} record`):'Purchasing control centre';
  $('recordMeta').textContent=record?[record.po||'PO not assigned',record.brand,record.supplier||'Supplier not recorded'].filter(Boolean).join(' · '):'Approved workflows and operational references';
}
function workflowTaskGroups(flow, steps) {
  const groups = flow.sections.map(section => ({ ...section, steps: [] }));
  const other = { title: 'Other workflow tasks', start: 'other', steps: [] };
  for (const step of steps) {
    const group = groups.find(stage => stage.title === step.section && step.number >= stage.start && step.number <= stage.end)
      || groups.find(stage => step.number >= stage.start && step.number <= stage.end) || other;
    group.steps.push(step);
  }
  return [...groups, other].filter(group => group.steps.length);
}

function remainingOrderLabel(record, count) {
  const codes = [...new Set((record.series_items || []).map(item => item.sku?.trim() || item.model?.trim()).filter(Boolean))];
  const product = codes.length
    ? `${codes.slice(0, 3).join(', ')}${codes.length > 3 ? ` +${codes.length - 3}` : ''}`
    : record.name?.trim();
  return [product, record.po || (product ? '' : 'Unnamed order'), `${count} remaining`].filter(Boolean).join(' · ');
}

function highlightNavigation(key) {
  for (const button of document.querySelectorAll('.sidebar .nav-button')) {
    if ((button.dataset.view || button.dataset.template) === key) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
}

function dashboard(){
  highlightNavigation('dashboard');
  void refreshWarehouseSummary();
  const flows = Object.entries(Workflow.templates);
  const incomplete = state.records.map(record => ({ record, count: progress(record).remaining.length })).filter(order => order.count);
  const remaining = incomplete.reduce((total, order) => total + order.count, 0);
  const workflowIcons = { charger: 'ϟ', cable: '⌁', tws: '◉', neckband: '∩', powerbank: '▤', wiredheadset: '♫', battery: '▣', backcoverglass: '▱', temperedglass: '◇', others: '▦' };
  $('screen').innerHTML=`<div class="overview-dashboard">

  <section class="overview-hero" aria-labelledby="overview-title">
    <div class="overview-hero-copy">
      <img class="overview-oms" src="oms.png" width="812" height="375" alt="OMS — Connect with confidence">
      <h1 id="overview-title">Purchasing overview</h1>
      <button type="button" class="primary overview-create" data-action="setup"><span aria-hidden="true">＋</span> New purchase order</button>

    </div>
    <div class="overview-showcase">
      <img class="overview-hero-photo" src="oms-collection.jpg" width="1536" height="1024" alt="OMS OM321B neckband, Black Vision case, X45 PRO charger, CB201 cable, T34 earbuds and X-PERT AC10 earbuds">
    </div>
      <dl class="overview-totals">
        <div><dt>Active orders</dt><dd><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h14v17H5z M9 2v4h6V2z M9 11h6M9 15h4"/></svg>${state.records.length.toLocaleString()}</dd></div>
        <div><dt>Orders with pending tasks</dt><dd><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l4 2"/></svg>${incomplete.length.toLocaleString()}</dd></div>
        <div><dt>Tasks remaining</dt><dd><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6l2 2 4-5M12 6h9M3 16l2 2 4-5M12 16h9"/></svg>${remaining.toLocaleString()}</dd></div>
      </dl>
      <div class="overview-brands" role="group" aria-label="Other brands">
        <img src="x-pert.png" alt="X-PERT">
        <img src="onesam.png" alt="ONESAM">
        <strong>HOTTU</strong>
      </div>
  </section>
  <div class="overview-tools">
  <section class="panel overview-pending"><h2 id="remainingOrdersTitle">Remaining workflow tasks</h2>
  ${incomplete.length ? `<label for="remainingOrder">Product or purchase order</label><select id="remainingOrder">
    <option value="">Choose an incomplete PO…</option>${incomplete.map(({ record, count }) => `<option value="${esc(record.id)}">${esc(remainingOrderLabel(record, count))}</option>`).join('')}
  </select>` : '<p>No workflows with unchecked tasks.</p>'}</section>
  <section class="panel history-search overview-search"><h2>Search products and documents</h2><label for="historyQuery">Product, model, detail or document</label><input id="historyQuery" type="search" placeholder="Try part of a model, supplier or filename in any order" autocomplete="off"><div id="historyResults" aria-live="polite"></div>${state.records.length?`<label for="historyRecord">Open a purchase order</label><select id="historyRecord"><option value="">Choose a record…</option>${state.records.map(record=>`<option value="${esc(record.id)}">${esc(record.name||'Unnamed product')} · ${esc(record.po||'PO not assigned')}</option>`).join('')}</select>`:''}</section>
  </div>
  <section class="overview-workflows" aria-labelledby="overview-workflow-title"><h2 id="overview-workflow-title">New order workflows</h2><div class="overview-workflow-grid">${flows.map(([id,flow])=>`<button type="button" class="overview-workflow-card" data-setup="${esc(id)}"><span class="overview-workflow-icon" aria-hidden="true">${workflowIcons[id] || '◇'}</span><span><strong>${esc(flow.title)}</strong><small>${flow.steps.length} steps</small></span><span class="overview-arrow" aria-hidden="true">→</span></button>`).join('')}</div></section>
  <aside class="overview-reference-card"><div><h2>Master reference</h2><p>Packaging, stickers, payment and cargo controls</p></div><button type="button" class="secondary" data-view="references">View references →</button></aside>
  </div>`;

}
function bindPreviousProduct(form, record, series, updatePackaging, updateStickerEstimate) {
  const model = form.elements.poModelCode;
  const flag = form.elements.previouslyProduced;
  const mode = form.querySelector('#seriesMode');
  const panel = form.querySelector('#previousProduct');
  const picker = panel.querySelector('select');
  const status = panel.querySelector('p');
  const list = form.querySelector('#seriesItems');
  const custom = form.querySelector('#customPackagingDetails');
  const copied = new Map();
  const edited = new WeakSet();
  let savedRows, source, options = [];
  const isSeries = () => !form.querySelector('#seriesSetup').disabled;
  const key = value => String(value || '').trim().toUpperCase().replace(/ +/g, ' ');

  form.addEventListener('input', ({target}) => {
    edited.add(target);
    copied.delete(target);
    if (list.contains(target)) savedRows = null;
  });
  list.addEventListener('click', e => { if (e.target.closest('button')) savedRows = null; });
  form.querySelector('#addSeriesItem').addEventListener('click', () => { savedRows = null; });

  function reset() {
    for (const [input, value] of copied) input.value = value;
    copied.clear();
    if (savedRows) {
      list.replaceChildren(...savedRows);
      series.updateRows();
    }
    savedRows = source = null;
    updatePackaging();
    updateStickerEstimate();
    form.elements.spec_product_type?.dispatchEvent(new Event('change'));
  }
  function put(input, value) {
    if (!input || edited.has(input) || value == null || value === '') return;
    if (record && input.value) return;
    if (input.tagName === 'SELECT' && ![...input.options].some(o => o.value === value)) return;
    copied.set(input, input.value);
    input.value = value;
  }
  function apply(choice) {
    reset();
    const {po, item} = choice;
    source = po;
    const fields = form.elements;
    for (const field of ['brand','supplier','moq','manufacturingCountry','destination','productionDate']) {
      put(fields[field], po[field]);
    }
    put(fields.currency, po.currency);
    const sameCurrency = fields.currency.value === po.currency;
    if (sameCurrency) put(fields.unitPrice, item?.unit_price ?? po.unitPrice);
    const style = item?.packaging || po.packagingDetails;
    if (style && !edited.has(custom) && !edited.has(fields.packagingDetails)) {
      put(fields.packagingDetails, packagingStyles.includes(style) ? style : 'custom');
      if (fields.packagingDetails.value === 'custom') put(custom, style);
    }
    updatePackaging();
    for (const input of form.querySelectorAll('#setupSpecifications [name^="spec_"]')) {
      put(input, cableKeys.includes(input.name) ? cableValue(po, input.name, item?.item_id) : po[input.name]);
    }
    fields.spec_product_type?.dispatchEvent(new Event('change'));
    if (isSeries() && !record && ![...list.querySelectorAll('[data-item-field]')].some(el => el.value)) {
      savedRows = [...list.children];
      list.innerHTML = po.series_items.map(row => seriesItemRow({
        ...row, quantity:null, unit_price:sameCurrency ? row.unit_price : null
      }, undefined, po)).join('');
      series.updateRows();
      updateStickerEstimate();
    }
    form.dataset.changed = 'true';
    status.textContent = 'Loaded from ' + po.po + '. Review prices and enter the new quantity and deadline.' +
      (sameCurrency ? '' : ' Prices were skipped because the currencies differ.');
  }
  function lookup() {
    reset();
    panel.hidden = flag.value !== 'yes';
    if (panel.hidden) return;
    const category = record?.template || form.elements.template.value;
    const requested = key(model.value);
    options = [];
    for (const po of state.records) {
      if (po.id === record?.id || po.template !== category || po.archived_at) continue;
      const rows = po.series_items || [];
      const add = (name, item) => {
        if (key(name) && (!requested || key(name) === requested)) options.push({po,item,name});
      };
      if (isSeries()) {
        if (rows.length) add(po.name);
      } else if (rows.length) rows.forEach(item => add(item.model,item));
      else add(po.name);
    }
    picker.replaceChildren(new Option('Choose a previous order…',''), ...options.map(({po,name},i) =>
      new Option([name,po.po,po.supplier].filter(Boolean).join(' · '), String(i))));
    picker.disabled = !options.length;
    status.textContent = !options.length ? 'No matching saved product in this workflow. Enter the details manually.' :
      requested ? 'Select the order to copy details from.' : 'Enter a model or series name, or choose a previous order.';
    if (requested && options.length === 1) {
      picker.value = '0';
      apply(options[0]);
    }
  }
  picker.addEventListener('change', () => {
    if (picker.value === '') return lookup();
    const choice = options[Number(picker.value)];
    if (!key(model.value)) {
      model.value = choice.name;
      model.dispatchEvent(new Event('input'));
      picker.value = String(options.findIndex(o => o.po === choice.po && o.item === choice.item));
    }
    apply(choice);
  });
  flag.addEventListener('change', lookup);
  mode.addEventListener('change', lookup);
  if (!record) form.elements.template.addEventListener('change', lookup);
  model.addEventListener('input', () => { if (flag.value === 'yes') lookup(); });
  return fields => {
    if (record || !source || source.template === 'others' || fields.currency !== source.currency) return;
    for (const k of [...packagingCostFields.map(([key]) => key), 'packaging_design','packaging_weight',
      'packaging_paper','packaging_uv','packaging_embossing','packaging_printing','packaging_hook']) {
      if (source[k] != null) (fields.packaging ??= {})[k] = source[k];
    }
    if (source.template === 'tws' && source.spec_silicone_cover_price != null) {
      (fields.specifications ??= {}).spec_silicone_cover_price = source.spec_silicone_cover_price;
    }
  };
}

function setup(templateId,record=null){
  highlightNavigation(record?.template || templateId);
  state.view = 'setup';
  const flow=record?.workflow || template(templateId);
  const savedPackaging = record?.packagingDetails || '';
  const isCustomPackaging = Boolean(savedPackaging && !packagingStyles.includes(savedPackaging));
  $('screen').innerHTML=`<section class="detail-head"><button class="back" data-action="back">← Back</button><div><span class="eyebrow">${record?'PURCHASE ORDER DETAILS':'SET UP WORKFLOW'}</span><h1 id="setupTitle">${esc(record?.po || flow.title)}</h1><p>${record ? esc(flow.title) : 'Enter a model number or series name. A PO number is assigned only when you save.'}</p></div>${record ? '<button type="button" class="secondary" data-action="open-workflow">Open workflow</button>' : ''}</section>
  <form class="form-panel" id="setupForm"><div class="form-grid">
  <label>Workflow<select name="template" ${record?'disabled':''}>${Object.entries(Workflow.templates).map(([id,item])=>`<option value="${id}" ${(record?.template||templateId)===id?'selected':''}>${item.title} · ${item.steps.length} steps</option>`).join('')}</select>${record?`<input type="hidden" name="template" value="${esc(record.template)}">`:''}</label>
  <label id="seriesModeLabel">Order type<select id="seriesMode"><option value="single">Single product</option><option value="series" ${record?.series_items?.length ? 'selected' : ''}>Product series</option></select></label>
  <label><span id="orderNameLabel">Model number (required)</span><input name="poModelCode" autocomplete="off" spellcheck="false" autocorrect="off" value="${esc(record?.name||'')}" maxlength="120" placeholder="e.g. AC10"></label>
  <label>Previously produced?<select name="previouslyProduced"><option value="no" ${record?.previouslyProduced!=='yes'?'selected':''}>No / not confirmed</option><option value="yes" ${record?.previouslyProduced==='yes'?'selected':''}>Yes — produced previously</option></select></label>
  <div class="spec-section wide-field" id="previousProduct" hidden>
    <label>Previous purchase order<select></select></label><p role="status"></p>
  </div>
  <label>Production date<input name="productionDate" type="date" value="${esc(record?.productionDate||'')}"></label>
  <label>PO number<input id="poPreview" value="${esc(record?.po||'')}" readonly aria-describedby="poHelp"><small id="poHelp" aria-live="polite">${record?.po?'Assigned PO number.':''}</small></label>
  <label>Brand<select name="brand"></select></label>
  <label>Supplier<input name="supplier" list="supplierOptions" value="${esc(record?.supplier||'')}" maxlength="120" placeholder="Choose or type a supplier" autocomplete="off"><datalist id="supplierOptions"></datalist></label>
  <label>Unit price<input name="unitPrice" type="number" min="0" step="0.01" value="${esc(record?.unitPrice ?? '')}" placeholder="e.g. 4.50"></label>
  <label>Currency<select name="currency">${['USD','LKR','AED','CNY','Other'].map(item=>`<option ${(record?.currency||'USD')===item?'selected':''}>${item}</option>`).join('')}</select></label>
  <label>Minimum order quantity (MOQ)<input name="moq" type="number" min="1" value="${esc(record?.moq||'')}" placeholder="Supplier MOQ"></label>
  <label>Manufacturing country<input name="manufacturingCountry" value="${esc(record?.manufacturingCountry||'')}" maxlength="80" placeholder="e.g. China"></label>
  <label>Destination<select name="destination">
    <option>Sri Lanka</option>
    <option ${record?.destination === 'UAE' ? 'selected' : ''}>UAE</option>
    <option value="Other" ${record?.destination === 'Other' ? 'selected' : ''}>Both</option>
  </select></label>
  <label>Order quantity<input name="quantity" type="number" min="1" value="${esc(record?.quantity||'')}" placeholder="Confirmed units"><output id="orderStickerEstimate" class="sticker-estimate" hidden></output></label>
  <div><label>Packaging details<select name="packagingDetails">
    <option value="">Select packing style…</option>
    ${packagingStyles.map(style => `<option${style === savedPackaging ? ' selected' : ''}>${style}</option>`).join('')}
    <option value="custom"${isCustomPackaging ? ' selected' : ''}>Other / custom</option>
  </select></label>
  <label id="customPackagingLabel"${isCustomPackaging ? '' : ' hidden'}>Custom packaging details
    <input id="customPackagingDetails" value="${esc(isCustomPackaging ? savedPackaging : '')}" maxlength="160" placeholder="Format, materials or supplier">
  </label></div>
  <label>Deadline<input name="deadline" type="date" value="${esc(record?.deadline||'')}"></label>
  <label class="wide-field">Current blocker / issue<textarea name="blocker" maxlength="1000" placeholder="Leave blank when no issue is confirmed">${esc(record?.blocker||'')}</textarea></label>
  <section class="spec-section wide-field"><div><span class="eyebrow">WORKFLOW-SPECIFIC DATA</span><h2>${flow.title} selections</h2><p>Select the known options and enter the confirmed details for this product.</p></div><div class="spec-grid" id="setupSpecifications">${technicalFields(templateId,record).join('')}</div></section>
  <fieldset id="seriesSetup" class="series-setup wide-field" hidden disabled><legend>Series items</legend>
    <p>The PO fields and specifications above apply to every item. Enter 2 to ${WenuraSeries.limit} models and their differences below. Item prices use the PO currency.</p>
    <label class="series-copy"><input id="copySeriesDetails" type="checkbox" aria-describedby="copySeriesHelp"> Auto-fill from Item 1</label>
    <p id="copySeriesHelp">Copies Item 1’s details into blank fields and new items. Enter each model name or number separately. You can edit or clear any copied field.</p>
    <div id="seriesItems"></div><button type="button" class="secondary" id="addSeriesItem">Add item</button>
    <output id="seriesStickerEstimate" class="sticker-estimate" hidden></output>
  </fieldset>
  </div><div class="form-actions">${record?'<button type="button" class="delete-record" data-action="delete-record">Archive this record</button>':''}<button type="button" class="secondary" data-action="back">Cancel</button><button class="primary">Save and open workflow</button></div></form>`;
  const form=$('setupForm');
  form.addEventListener('input', ({target}) => {
    if (target.matches('[name=poModelCode], [data-item-field=model]')) target.setCustomValidity('');
  });
  form.addEventListener('input', () => { form.dataset.changed = 'true'; });
  form.querySelector('#setupSpecifications').addEventListener('change', ({ target }) => {
    if (batteryCapacityFields.has(target.name)) target.value = formatBatteryCapacity(target.value);
  });
  const supplierOptions = form.querySelector('#supplierOptions');
  void Workspace.supplierChoices().then(choices => {
    if (form.isConnected) supplierOptions.replaceChildren(...choices.map(choice => new Option(choice, choice)));
  }).catch(() => {
    if (form.isConnected) form.elements.supplier.placeholder = 'Type supplier name';
  });
  function updateBrands(category, selected) {
    const brands = category === 'others' ? [...Workflow.brands, 'OTHERS'] : Workflow.brands;
    form.elements.brand.replaceChildren(...brands.map(brand => new Option(brand, brand, false, brand === selected)));
    if (!brands.includes(selected)) form.elements.brand.value = 'OMS';
  }
  updateBrands(record?.template || templateId, record?.brand);
  const series = bindSeriesForm(form, templateId, record);
  function updateStickerEstimate() {
    const category = record?.template || form.elements.template.value;
    const stickerStep = (record?.workflow || template(category))?.steps.some(step => step.label === stickerStepLabel);
    const orderEstimate = form.querySelector('#orderStickerEstimate');
    const seriesEstimate = form.querySelector('#seriesStickerEstimate');
    const isSeries = !form.querySelector('#seriesSetup').disabled;
    orderEstimate.hidden = !stickerStep || isSeries;
    seriesEstimate.hidden = !stickerStep || !isSeries;
    if (stickerStep) {
      const quantities = isSeries ? series.read().map(item => item.quantity) : [];
      (isSeries ? seriesEstimate : orderEstimate).textContent = stickerEstimate(form.elements.quantity.valueAsNumber, quantities);
    }
  }
  form.addEventListener('input', event => {
    if (event.target.matches('[name=quantity],[data-item-field=quantity]')) updateStickerEstimate();
  });
  form.addEventListener('change', event => {
    if (event.target.matches('#seriesMode,#copySeriesDetails,[name=template]')) updateStickerEstimate();
  });
  form.addEventListener('click', event => {
    if (event.target.matches('#addSeriesItem,[data-remove-series-item]')) updateStickerEstimate();
  });
  updateStickerEstimate();
  const customPackaging = form.querySelector('#customPackagingDetails');
  const updatePackaging = () => {
    const supplierStandard = (record?.template || form.elements.template.value) === 'others';
    form.elements.packagingDetails.closest('div').hidden = supplierStandard;
    form.elements.packagingDetails.disabled = supplierStandard;
    const showCustom = !supplierStandard && form.elements.packagingDetails.value === 'custom';
    form.querySelector('#customPackagingLabel').hidden = !showCustom;
    customPackaging.required = showCustom;
  };
  form.elements.packagingDetails.addEventListener('change', updatePackaging);
  updatePackaging();
  const feedback = document.createElement('p');
  feedback.id = 'setupFeedback';
  feedback.setAttribute('role', 'alert');
  feedback.hidden = true;
  form.querySelector('.form-actions').before(feedback);
  const bindBudField = () => {
    const productType = form.elements.spec_product_type, buds = form.elements.spec_tws_bud_configuration;
    if (!productType || !buds) return;
    const update = () => {
      const isTws = productType.value === 'TWS';
      $('twsBudField').hidden = !isTws;
      buds.required = isTws;
    };
    productType.addEventListener('change', update);
    update();
  };
  if (!record) form.elements.template.addEventListener('change', event => {
    const category = event.target.value;
    highlightNavigation(category);
    $('setupTitle').textContent = template(category).title;
    $('setupSpecifications').innerHTML = technicalFields(category, null).join('');
    updateBrands(category, form.elements.brand.value);
    series.update(category);
    updatePackaging();
    bindBudField();
  });
  bindBudField();
  if (!record) {
    const name = form.elements.poModelCode;
    const preview = form.querySelector('#poPreview');
    const help = form.querySelector('#poHelp');
    let requestedCategory = null;
    let request = 0;
    async function refreshNumber() {
      const isSeries = !form.querySelector('#seriesSetup').disabled;
      const category = name.value.trim() && (isSeries || validModelCode(name.value)) ? form.elements.template.value : '';
      if (category === requestedCategory) return;
      requestedCategory = category;
      const token = ++request;
      preview.value = '';
      preview.placeholder = category ? 'Checking next number…' : 'Auto-generated';
      help.textContent = category ? '' : 'Enter a model number or series name to see the next PO number.';
      if (!category) return;
      try {
        const number = await Workspace.previewPoNumber(category);
        if (token !== request) return;
        preview.value = number;
        help.textContent = 'Next available number. Confirmed when you save.';
      } catch {
        if (token !== request) return;
        requestedCategory = null;
        preview.placeholder = 'Assigned on save';
        help.textContent = 'Preview unavailable. The number will be assigned when you save online.';
      }
    }
    $('seriesMode').addEventListener('change', refreshNumber);
    name.addEventListener('input', refreshNumber);
    name.addEventListener('change', refreshNumber);
    form.elements.template.addEventListener('change', refreshNumber);
    refreshNumber();
  }
  const copyPreviousCosts = bindPreviousProduct(form, record, series, updatePackaging, updateStickerEstimate);
  form.onsubmit = event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    const model = form.elements.poModelCode;
    values.name = model.value.trim();
    delete values.poModelCode;
    const isSeries = !form.querySelector('#seriesSetup').disabled;
    const unchanged = record && !record.series_items?.length && model.value === record.name;
    if (unchanged && !isSeries) values.name = record.name;
    const inputs = isSeries ? [...form.querySelectorAll('[data-item-field=model]')] : [model];
    for (const input of inputs) {
      const legacy = isSeries ? record?.series_items?.some((item, index) =>
        WenuraSeries.itemId(item, record.series_revision, index) === input.closest('[data-item-id]').dataset.itemId && item.model === input.value) : unchanged;
      if (!legacy && !validModelCode(input.value)) {
        input.setCustomValidity(modelHint);
        input.reportValidity();
        return;
      }
    }
    for (const name of batteryCapacityFields) {
      if (name in values) values[name] = formatBatteryCapacity(values[name]);
    }
    if (values.packagingDetails === 'custom') values.packagingDetails = customPackaging.value;
    const fields = WenuraAPI.fields(values);
    copyPreviousCosts(fields);
    feedback.hidden = true;
    const items = series.read();
    if (items.length && values.template === 'cable') {
      const rows = [...form.querySelectorAll('#seriesItems .series-item')];
      for (const key of cableKeys) {
        fields.specifications[key] = Object.fromEntries(rows.map(row =>
          [row.dataset.itemId, row.querySelector('[data-item-field="' + key + '"]').value.trim()]));
      }
    }
    const seriesError = WenuraSeries.validate(values.template, fields.name, items);
    if (seriesError) {
      feedback.textContent = seriesError;
      feedback.hidden = false;
      return;
    }
    if (record?.series_items?.length && !items.length && !window.confirm('Convert this order to a single product and remove its item details?')) return;
    const previousItems = record?.series_items || [];
    if (items.length !== previousItems.length || items.some((item, index) =>
      Object.keys(item).some(key => item[key] !== previousItems[index]?.[key]))) {
      fields.series_items = items;
    }
    void Workspace.run(async () => {
      const saved = await Workspace.command(record
        ? { action: 'edit', po_id: record.id, expected_revision: record.revision, fields }
        : { action: 'create', category: values.template, fields });
      if (!saved) throw new Error('The purchase order could not be opened. Use Sync now to reload the workspace.');
      const previous = previousScreens.at(-1);
      if (previous?.view === 'workflow' && previous.id === saved.id) previousScreens.pop();
      await openOrder(saved);
    }, message => {
      feedback.textContent = message;
      feedback.hidden = false;
    });
  };
}
function markSection(record, group) {
  if (Workspace.busy || !Workspace.canQueue || current()?.id !== record.id) return;
  const pending = group.steps.filter(step => !current().done[step.id]);
  if (!pending.length || !window.confirm(
    `${record.po} · ${group.title}\nMark all ${pending.length} remaining steps in this section as complete?\nOnly confirm if you have completed the work.`
  )) return;
  void Workspace.run(() => Workspace.enqueue(pending.map(step => ({
    kind: 'step', id: crypto.randomUUID(),
    command: { action: 'set_step', po_id: record.id, step_id: step.id, marked: true, expected_marked: false }
  }))));
}

function renderWorkflowTasks(record, item = progress(record)) {
  const remainingOnly = state.workflowFilter === 'remaining';
  $('workflowExtras').hidden = remainingOnly;
  $('workflowRemaining').textContent = `Remaining tasks (${item.remaining.length})`;
  $('workflowRemaining').setAttribute('aria-pressed', String(remainingOnly));
  $('workflowAll').setAttribute('aria-pressed', String(!remainingOnly));
  const groups = workflowTaskGroups(item.flow, remainingOnly ? item.remaining : item.flow.steps);
  const packagingGroup = remainingOnly ? null : groups.find(group => ['Packaging', 'Mandatory packaging'].includes(group.title));
  const costSection = $('productCosts');
  const costStorage = $('workflowCostStorage');
  // Keep the form and any unsaved inputs when the workflow steps are refreshed or filtered.
  costStorage.append(costSection);
  $('workflowTasks').innerHTML = groups.length ? groups.map(({ title, start, end, steps }, index) => {
    const count = steps.filter(step => !record.done[step.id]).length;
    return `
    <section class="workflow-group"><header>${start === 'other' ? '' : `<span>${String(start).padStart(2,'0')}–${String(end).padStart(2,'0')}</span>`}
      <h2>${esc(title)}</h2><small>${count ? count + ' remaining' : '✓ Complete'}</small>
      ${count ? `<button type="button" class="secondary" data-mark-section="${index}"
        aria-label="Mark all remaining steps in ${esc(title)}" ${Workspace.canQueue ? '' : 'disabled'}>Mark all</button>` : ''}</header>
      ${packagingGroup?.start === start ? packagingSelections(record) : ''}
      ${steps.map(step => `<label class="step ${record.done[step.id] ? 'complete' : ''}">
        <input type="checkbox" data-step="${esc(step.id)}" ${Workspace.canQueue ? '' : 'disabled'} ${record.done[step.id] ? 'checked' : ''}>
        <span class="step-number">${String(step.number).padStart(2,'0')}</span>
        <span>${esc(step.label)}${step.label === stickerStepLabel ? `<small class="sticker-estimate">${esc(stickerEstimate(record.quantity, record.series_items?.map(item => item.quantity)))}</small>` : ''}${record.template === 'charger' && step.number === 14 ? '<small>Sticker work starts after supplier confirmation and can run in parallel.</small>' : ''}${record.template === 'charger' && step.number === 28 ? '<small>Company-supplied packaging must arrive before manufacturing completion.</small>' : ''}</span>
      </label>`).join('')}</section>`;
  }).join('') : '<p class="workflow-empty">All workflow tasks are checked.</p>';
  for (const button of $('workflowTasks').querySelectorAll('[data-mark-section]')) {
    button.onclick = () => markSection(record, groups[button.dataset.markSection]);
  }
  if (!remainingOnly && record.template !== 'others') {
    if (!packagingGroup) $('workflowTasks').insertAdjacentHTML('afterbegin', '<section class="packaging-selections" id="packagingSelections"><h3>Packaging selections</h3></section>');
    $('packagingSelections').append(costSection);
    $('packagingSelections').insertAdjacentHTML('beforeend', packingInvoicePanel(record));
  }
}

function workflow(record){
  highlightNavigation(record.template);
  state.view = 'workflow';
  const item=progress(record), flow=item.flow;
  $('screen').innerHTML=`<section class="detail-head"><button class="back" data-action="back">← Back</button><div><span class="eyebrow">PURCHASE ORDER WORKFLOW</span><h1>${esc(flow.title)}</h1><p>${esc(record.name||'New product record')} · ${esc(record.po||'PO not assigned')} · ${flow.steps.length} approved steps</p></div><button class="primary" data-action="edit">Edit details</button></section>
  <section class="progress-summary"><strong>${item.done} / ${flow.steps.length}</strong><div><span style="width:${item.done/flow.steps.length*100}%"></span></div><small>${record.completed?`Product marked completed${record.completedAt?` on ${esc(new Date(record.completedAt).toLocaleDateString())}`:''}. ${flow.steps.length-item.done} task(s) remain unchecked.`:(item.next?`Next action: ${esc(item.next.label)}`:'All steps marked as complete. Confirm the product is finished below.')}</small></section>
  <div class="workflow-task-filter" role="group" aria-label="Workflow task view">
    <button type="button" class="secondary" id="workflowRemaining" data-workflow-filter="remaining" aria-controls="workflowTasks">Remaining tasks</button>
    <button type="button" class="secondary" id="workflowAll" data-workflow-filter="all" aria-controls="workflowTasks">Full workflow</button>
  </div>
  <div id="workflowExtras"><section class="completion-panel"><div><strong>Status: ${record.completed?'Completed':'In progress'}</strong><p>${record.completed?'Unchecked tasks remain visible below.':'You can confirm completion even if some tasks remain unchecked.'}</p></div><button type="button" class="${record.completed?'secondary':'primary'}" data-action="${record.completed?'reopen-product':'complete-product'}">${record.completed?'Reopen product':'Mark product completed'}</button></section>
  <div class="workflow-actions"><button type="button" class="delete-record" data-action="delete-record">Remove workflow</button></div>
  ${seriesSummary(record)}${documentPanel(record)}</div><div id="workflowCostStorage" hidden>${packagingCosts(record)}</div><section class="steps-panel" id="workflowTasks"></section>`;
  renderWorkflowTasks(record, item);
}
function references(){
  highlightNavigation('references');
  $('screen').innerHTML=`<section class="detail-head"><button class="back" data-action="back">← Back</button><div><span class="eyebrow">MASTER REFERENCE</span><h1>Operating controls</h1><p>Universal controls support each product workflow; they do not replace approved step numbers.</p></div></section>
  <div class="reference-grid"><section class="panel"><div class="panel-head"><h2>Universal purchasing & packaging</h2><span class="pill">${Workflow.universal.length} REFERENCES</span></div><div class="reference-list">${Workflow.universal.map(([code,label])=>`<div><b>${code}</b><span>${label}</span></div>`).join('')}</div></section><section class="panel"><div class="panel-head"><h2>Packaging standards</h2><span class="pill">CONFIRMED</span></div><ul class="tight"><li>Choose Supplier-designed, Own-brand or PACKING SHOP for each product.</li><li>Weights: 350g, 375g, 400g, 450g, 700g, 725g, 750g.</li><li>Glossy, matte, Vietnam or silver paper; UV/embossing where applicable.</li><li>Pantone preferred; CMYK otherwise. Plastic hooks: OMS red, EXPERT blue.</li><li>Compare quotations against like-for-like references before approval.</li></ul></section><section class="panel wide"><div class="panel-head"><h2>Packaging dimensions</h2><span class="pill">MM · ORDER UNCONFIRMED</span></div><table><thead><tr><th>Category</th><th>Dimensions</th><th>Remark</th></tr></thead><tbody>${Workflow.packaging.map(row=>`<tr><td>${row[0]}</td><td>${row[1]} mm</td><td>${row[2]}</td></tr>`).join('')}</tbody></table><p class="table-note">Dimension order has not been confirmed. The duplicate Charger row is retained from the original chart.</p></section><section class="panel wide"><div class="panel-head"><h2>Payment, shipping & cargo controls</h2><span class="pill">UNIVERSAL</span></div><ol class="tight"><li>Confirm production and packing; settle outstanding balance unless an explicitly agreed early-dispatch exception applies.</li><li>Obtain the original packing list, request Boss’s shipping mark, verify its application, and obtain the updated packing list.</li><li>Use the Boss-confirmed cargo address, verify delivery to the correct facility, and collect the cargo slip as receipt evidence.</li></ol></section></div><section class="panel catalogue"><div class="panel-head"><h2>Product portfolio</h2><span class="pill">${Workflow.catalogue.length} CATEGORIES</span></div>${Workflow.catalogue.map(name=>`<span>${name}${({'Phone chargers':' · 37 steps','Phone cables':' · 23 steps','TWS / OWS':' · 37 steps'}[name]||' · workflow pending')}</span>`).join('')}</section>`;
}
function render(){setHeader();if(state.view==='stock') return showNansha();state.view==='references'?references():dashboard();}

const historyDetails = [
  ['Battery capacity', ['battery capacity', 'capacity', 'mah'], [...batteryCapacityFields]],
  ['Charging-case battery capacity', ['charging case battery capacity', 'charging case capacity', 'case battery capacity', 'case capacity'], ['spec_case_battery']],
  ['Earbud battery capacity', ['individual bud battery capacity', 'earbud battery capacity', 'bud battery capacity', 'bud capacity'], ['spec_bud_battery']],
  ['Battery capacity in casing', ['battery capacity in casing'], ['spec_battery']],
  ['Rated / tested output capacity', ['rated vs real output capacity', 'output capacity'], ['spec_capacity']],
  ['Energy density and capacity', ['energy density and capacity', 'energy density'], ['spec_energy_density']],
  ['Supplier', ['supplier', 'vendor', 'supplies', 'supplied'], ['supplier']],
  ['Unit price', ['unit price', 'price per unit', 'cost per unit', 'price', 'cost'], ['unitPrice']],
  ['Quantity', ['order quantity', 'quantity', 'order qty', 'qty', 'units were ordered', 'units ordered'], ['quantity']],
  ['Packaging', ['packaging details', 'packaging', 'packing style', 'packing'], ['packagingDetails']],
  ['Production date', ['production date', 'date produced', 'produced', 'manufactured'], ['productionDate']],
  ['Manufacturing country', ['manufacturing country', 'country of manufacture', 'made'], ['manufacturingCountry']],
  ['Minimum order quantity', ['minimum order quantity', 'moq'], ['moq']],
  ['Wattage', ['charging wattage', 'wattage', 'watts'], ['spec_wattage']],
  ['Ports', ['charging ports', 'ports'], ['spec_ports']],
  ['Charging protocols', ['charging protocols', 'charging protocol'], ['spec_protocols']],
  ['Talk time', ['talk time', 'talking time'], ['spec_talk_time']],
  ['Brand', ['brand', 'brand name'], ['brand']],
  ['Colour / finish', ['colour', 'color', 'finish'], ['spec_finish', 'spec_colours']],
  ['SKU / product code', ['sku', 'product code'], ['sku']]
];
const historyWords = value => String(value ?? '').toLowerCase().replace(/['’]s\b/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const historyModel = value => historyWords(value).replace(/\b([a-z]+) (\d+[a-z\d]*)\b/g, '$1$2');
const historySpecTitle = key => key.slice(5).replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase());

function oneSearchEdit(first, second) {
  if (Math.abs(first.length - second.length) > 1) return false;
  if (first.length > second.length) [first, second] = [second, first];
  let index = 0;
  while (index < first.length && first[index] === second[index]) index++;
  if (first.length !== second.length) return first.slice(index) === second.slice(index + 1);
  return first.slice(index + 1) === second.slice(index + 1) ||
    (first[index] === second[index + 1] && first[index + 1] === second[index] && first.slice(index + 2) === second.slice(index + 2));
}

function searchPhrases(text, phrase) {
  const expected = phrase.split(' ');
  const words = text.split(' ');
  const maxEdits = expected.length > 1 && phrase.length >= 11 ? 2 : 1;
  const hits = [];
  for (let start = 0; start <= words.length - expected.length; start++) {
    const errors = expected.flatMap((word, offset) => {
      const actual = words[start + offset];
      if (word === actual) return [];
      const digits = value => value.replace(/\D/g, '');
      const lookalikes = value => value.replace(/o/g, '0').replace(/[il]/g, '1');
      const sameCodeShape = digits(word).length === digits(actual).length ||
        ((/\d/.test(word) || /\d/.test(actual)) && lookalikes(word) === lookalikes(actual));
      return [Math.min(word.length, actual.length) >= 3 && Math.max(word.length, actual.length) >= 4 &&
        !/^\d+$/.test(word) && sameCodeShape && oneSearchEdit(word, actual) ? 1 : Infinity];
    });
    if (errors.length <= maxEdits && errors.every(Number.isFinite)) {
      hits.push({ distance: errors.length, rest: [...words.slice(0, start), ...words.slice(start + expected.length)].join(' ') });
    }
  }
  return hits;
}

function searchSubject(text) {
  return text.trim()
    .replace(/^(?:(?:what|which|when|where|who|how|much|many|is|are|was|were|the|of|for|from|can|could|you|show|tell|me|find|give|get|open|please|does|did|do|has|had) )+/g, '')
    .replace(/(?:^| )(?:is|are|was|were|of|for|from|please|have|has|cost|made)(?:(?: (?:is|are|was|were|of|for|from|please|have|has|cost|made))*)$/g, '');
}

// Match fragments within a field, then combine words in any order across fields.
function fragmentRank(query, values) {
  const words=historyWords(query).split(' ').filter(w=>w&&!/^(?:of|the|for|please|show|find|me|what|is|are|from|give)$/.test(w));
  if(!words.length)return Infinity;
  const fields=values.filter(v=>v!=null&&v!=='').map(historyWords).filter(Boolean);
  const compact=fields.map(f=>f.replaceAll(' ',''));
  const joined=words.join('');
  if(compact.includes(joined))return 0;
  if(compact.some(f=>f.includes(joined)))return 1;
  const tokens=fields.flatMap(f=>f.split(' '));
  let score=1;
  for(const w of new Set(words)){
    if(tokens.includes(w))continue;
    if(compact.some(f=>f.includes(w))){score++;continue;}
    // Never silently exchange model numbers or numeric specifications.
    if(w.length<4 || w.length>64 || /^\d+$/.test(w))return Infinity;
    const digits=w.replace(/\D/g,'');
    const near=tokens.some(t=>{
      if(t.length<3||t.replace(/\D/g,'')!==digits)return false;
      if(oneSearchEdit(w,t))return true;
      if(w.length<5||digits||t.length<=w.length)return false;
      for(let i=0;i+w.length<=t.length;i++)if(oneSearchEdit(w,t.slice(i,i+w.length)))return true;
      return false;
    });
    if(!near)return Infinity;
    score+=5;
  }
  return score;
}

function productFragments(query,records){
  return records.map(record=>{
    const fields=[record.name,record.po,record.brand,record.supplier,record.template,record.packagingDetails,
      record.manufacturingCountry,record.productionDate,record.sku];
    for(const [key,value] of Object.entries(record)){
      if(key.startsWith('spec_')&&value!=null&&String(value).trim())fields.push(historySpecTitle(key),...(typeof value === 'object' ? Object.values(value) : [value]));
    }
    for(const [label,,keys] of historyDetails){
      if(keys.some(k=>record[k]!=null&&String(record[k]).trim()))fields.push(label);
    }
    const ranks=[fragmentRank(query,fields)];
    for(const item of record.series_items||[])ranks.push(fragmentRank(query,[...fields,item.model,item.sku,item.colour]));
    return {record,rank:Math.min(...ranks)};
  }).filter(x=>Number.isFinite(x.rank)).sort((a,b)=>a.rank-b.rank);
}

function searchNameRank(subject, name, partial = false) {
  if (!subject || !name) return Infinity;
  if (subject === name) return 0;
  if (` ${name} `.includes(` ${subject} `) || (partial && name.includes(subject))) return 1;
  return Math.min(...searchPhrases(name, subject).map(hit => hit.distance + 2));
}

function closestSearchMatches(matches) {
  const best = Math.min(...matches.map(match => match.rank));
  return matches.filter(match => match.rank === best && Number.isFinite(best));
}

function historyLookup(query, records) {
  const term = historyWords(query);
  const products = records.filter(record => record.previouslyProduced === 'yes');
  const names = products.flatMap(record => [{ record, names: [record.name, record.po] },
    ...(record.series_items || []).map(item => ({ record, item, names: [item.model, item.sku] }))])
    .map(entry => ({ ...entry, names: entry.names.map(historyModel).filter(Boolean) }));
  const findNames = (subject, partial) => closestSearchMatches(names.map(entry => ({ ...entry,
    rank: Math.min(...entry.names.map(name => searchNameRank(subject, name, partial))) })));
  const plain = findNames(historyModel(term), true);
  const exactName = plain.some(match => match.rank === 0);
  if (exactName) return { exactName, matches: [...new Set(plain.map(match => match.record))] };
  const specs = [...new Set(products.flatMap(record => Object.keys(record).filter(key => key.startsWith('spec_'))))];
  const details = [...historyDetails, ...specs.map(key => [historySpecTitle(key), [historyWords(historySpecTitle(key))], [key]])];
  if (/^where\b/.test(term)) details.unshift(['Manufacturing country', ['manufactured', 'produced'], ['manufacturingCountry']]);
  if (/^when\b/.test(term)) details.unshift(['Production date', ['made'], ['productionDate']]);
  const candidates = details.flatMap(([label, aliases, keys]) => aliases.flatMap(alias => searchPhrases(term, alias).map(hit => {
    const model = historyModel(searchSubject(hit.rest));
    let matches = findNames(model, false);
    if(!matches.length && model) matches=names.map(entry=>({...entry,rank:fragmentRank(model,entry.names)}))
      .filter(x=>Number.isFinite(x.rank)).sort((a,b)=>a.rank-b.rank);
    return { label, keys, alias, model, matches, distance: hit.distance, modelRank: matches[0]?.rank ?? Infinity };
  }))).sort((first, second) => first.modelRank - second.modelRank || first.distance - second.distance || second.alias.length - first.alias.length);
  const requested = candidates[0];
  if (requested?.matches.length || (!plain.length && requested)) {
    const matches = requested.matches.filter(match => match.item || !requested.matches.some(other => other.record === match.record && other.item));
    return { requested, model: requested.model, matches, approximate: Boolean(requested.distance || requested.modelRank >= 2) };
  }
  return { matches: [...new Set(plain.map(match => match.record))], approximate: plain[0]?.rank >= 2 };
}

function historyDetailValues({ record, item }, keys) {
  const itemValues = item && { quantity: item.quantity, unitPrice: item.unit_price ?? record.unitPrice,
    packagingDetails: item.packaging || record.packagingDetails, spec_finish: item.colour || record.spec_finish,
    spec_colours: item.colour ? '' : record.spec_colours, sku: item.sku };
  const capacityLabels = {
    spec_case_battery: 'Charging case', spec_bud_battery: 'Earbud', spec_battery: 'In casing', spec_capacity: 'Rated / tested'
  };
  return keys.flatMap(key => {
    let value = itemValues && Object.hasOwn(itemValues, key) ? itemValues[key] : record[key];
    if (value && typeof value === 'object' && ['spec_electrical', 'spec_connectors'].includes(key)) {
      value = item ? value[item.item_id] : (record.series_items || [])
        .filter(row => value[row.item_id]).map(row => row.model + ': ' + value[row.item_id]).join(' · ');
    }
    if (value == null || String(value).trim() === '') return [];
    if (key === 'unitPrice') value = `${value} ${record.currency || ''}`.trim();
    if (batteryCapacityFields.has(key)) value = formatBatteryCapacity(String(value));
    if (key === 'spec_energy_density' && keys.length > 1) {
      value = value.match(/\b\d+(?:[ ,.]\d+)*\s*(?:mAh|Ah|Wh)\b/gi)?.map(formatBatteryCapacity).join(' · ');
      if (!value) return [];
    }
    return [keys.length > 1 && capacityLabels[key] ? `${capacityLabels[key]}: ${value}` : String(value)];
  });
}

function searchDocuments(query) {
  const term = searchSubject(historyWords(query));
  if (!term) return null;
  const results = [];
  const knownIdentifiers = new Set(state.records.flatMap(record => [record.po, record.name,
    ...(record.series_items || []).flatMap(item => [item.model, item.sku])]).map(historyModel).filter(Boolean));
  for (const record of state.records) {
    if (!record.attachments?.length) continue;
    const targets = documentTargets(record);
    for (const file of record.attachments) {
      if (file.status && file.status !== 'ready') continue;
      const target = file.series_item;
      const currentModel = target && (targets.find(item => item.ref === target.ref)?.model || target.model);
      const model = currentModel || record.name;
      const type = documentTypeLabel(record, file);
      const filename = historyModel(file.original_name);
      const types = [...new Set([historyWords(type), historyWords(file.category)].filter(Boolean))];
      const applicableItems = target
        ? (record.series_items || []).filter(item => item.model === currentModel)
        : record.series_items || [];
      const identifiers = [record.po, record.name, currentModel, target?.model,
        ...applicableItems.flatMap(item => [item.model, item.sku])].map(historyModel).filter(Boolean);
      const typeRanks = types.flatMap(label => [searchNameRank(term, label), ...searchPhrases(term, label).map(hit => {
        const identifier = historyModel(searchSubject(hit.rest));
        const identifierRank = identifier ? Math.min(...identifiers.map(name => searchNameRank(identifier, name))) : 0;
        if (identifierRank >= 2 && knownIdentifiers.has(identifier)) return Infinity;
        return hit.distance ? identifierRank + 2 + hit.distance : identifierRank;
      })]);
      const fragments=fragmentRank(term,[file.original_name,...types,...identifiers,record.supplier,record.brand]);
      const rank = Math.min(searchNameRank(historyModel(term), filename, true), ...typeRanks, fragments);
      if (Number.isFinite(rank)) results.push({ record, file, model, type, rank });
    }
  }
  if (!results.length) return null;
  const ranked = results.sort((a,b)=>a.rank-b.rank);
  const approximate = ranked[0].rank >= 2;
  const html = `<section class="document-search-results" aria-label="Matching documents">${approximate ? '<p>Closest matching documents</p>' : ''}<ul>${ranked.map(({ record, file, model, type }) =>
    `<li><div><strong>${esc(file.original_name)}</strong><small>${esc([type, model, record.po].filter(Boolean).join(' · '))}</small></div>
      ${viewDocumentButton(record, file)}</li>`).join('')}</ul>${Workspace.connected ? '' : '<p>Connect to the internet to view documents.</p>'}</section>`;
  return { html, approximate };
}

function searchHistory(query){
  const output=$('historyResults');if(!output)return;
  if(!historyWords(query)){output.innerHTML='<p>Search previous production details, a filename, or a document type such as “packing list AC10”.</p>';return;}
  let { matches, requested, model, exactName, approximate } = historyLookup(query, state.records);
  const documents = searchDocuments(query);
  const extra=requested&&matches.length?[]:productFragments(query,state.records);
  if(!requested || !matches.length){
    if(extra.length){
      const primary=requested?[]:matches;
      matches=[...new Set([...primary,...extra.map(x=>x.record)])];
      requested=null;
      approximate=!!approximate||extra.some(x=>x.rank>=6);
    }
    if(!matches.length && documents){output.innerHTML=documents.html;return;}
  }
  if (requested && !model) {
    output.innerHTML = '<p>Include the product or model, for example “battery capacity of AC10”.</p>';
    return;
  }
  if(!matches.length){output.innerHTML='<p>No matching products or documents were found.</p>';return;}
  if (requested) {
    const rows = matches.map(match => {
      const { record, item } = match;
      const values = historyDetailValues(match, requested.keys);
      return `<tr><th scope="row">${esc(item?.model || record.name || 'Unnamed product')}</th>
        <td>${values.length ? values.map(esc).join('<br>') : 'Not recorded'}</td>
        <td><button type="button" class="link-button" data-open="${esc(record.id)}">${esc(record.po || 'Open order')}</button></td></tr>`;
    }).join('');
    output.innerHTML = `${documents?.html || ''}${approximate ? '<p>Closest match for this question. Check the model and detail below.</p>' : ''}<div class="history-table history-detail"><table><thead><tr><th scope="col">Product / model</th>
      <th scope="col">${esc(requested.label)}</th><th scope="col">Source PO</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    return;
  }
  const fields=[['Product','name'],['Brand','brand'],['Workflow','template'],['Production date','productionDate'],['PO number','po'],['Supplier','supplier'],['Unit price','unitPrice'],['Currency','currency'],['Packaging','packagingDetails'],['Quantity','quantity'],['MOQ','moq'],['Manufacturing country','manufacturingCountry']];
  const specs=[...new Set(matches.flatMap(record=>Object.keys(record).filter(key=>key.startsWith('spec_'))))].sort();
  const value=(record,key)=>{
    if (key === 'template') return template(record.template)?.title || record.template;
    if (key === 'series_items') return record.series_items?.map(item => item.sku ? `${item.model} (${item.sku})` : item.model).join(', ');
    if (cableKeys.includes(key)) return historyDetailValues({record}, [key])[0];
    return record[key];
  };
  if (matches.some(record => record.series_items?.length)) fields.splice(1, 0, ['Series items','series_items']);
  const rows=[...fields,...specs.map(key=>[historySpecTitle(key),key])].map(([label,key])=>`<tr><th scope="row">${esc(label)}</th>${matches.map(record=>`<td>${esc(value(record,key)||'Not recorded')}</td>`).join('')}</tr>`).join('');
  output.innerHTML=`${documents?.html || ''}<p>${approximate ? 'Closest matching products.' : `${matches.length} matching record${matches.length===1?'':'s'} found.`}</p><div class="history-table"><table><thead><tr><th scope="col">Detail</th>${matches.map(record=>`<th scope="col">${esc(record.name||'Unnamed product')}<br><button class="link-button" data-open="${esc(record.id)}">Open record</button></th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

// Keep navigation local to the signed-in workspace. Never leave the app on Back.
const previousScreens = [];
function rememberScreen() {
  previousScreens.push({
    view: state.view, id: state.active, filter: state.workflowFilter,
    query: $('historyQuery')?.value, top: window.scrollY,
    category: $('setupForm')?.elements.template.value,
    revision: current()?.revision,
    formNodes: state.view === 'setup' ? [...$('screen').childNodes] : null
  });
  if (previousScreens.length > 24) previousScreens.shift();
}
async function goBack() {
  const dirty = $('setupForm')?.dataset.changed || $('packagingCostForm')?.dataset.dirty ||
    [...document.querySelectorAll('.document-panel input[type=file]')].some(input => input.files.length);
  if (dirty && !window.confirm('Leave this page and discard unsaved changes or unqueued files?')) return;
  let page;
  do { page = previousScreens.pop(); }
  while (page?.id && !state.records.some(r => r.id === page.id));
  state.view = page?.view || 'dashboard';
  state.active = page?.id || null;
  state.workflowFilter = page?.filter || 'all';
  setHeader();
  if (state.view === 'setup' && page.revision === current()?.revision) {
    $('screen').replaceChildren(...page.formNodes);
    highlightNavigation(page.category);
  } else if (state.view === 'setup') setup(page.category, current());
  else if (state.view === 'workflow') workflow(current());
  else await render();
  if (page?.query && $('historyQuery')) {
    $('historyQuery').value = page.query;
    searchHistory(page.query);
  }
  $('screen').focus({preventScroll:true});
  window.scrollTo({top:page?.top || 0,behavior:'instant'});
}

function clearWorkspaceRecords() {
  previousScreens.length = 0;
  window.Payments?.clear();
  const preview = $('documentPreview');
  if (preview.open) preview.close();
  clearDocumentPreview();
  state.records = [];
  state.active = null;
  state.workflowFilter = 'all';
  state.view = 'dashboard';
  $('screen').replaceChildren();
  setHeader();
}

function updateWorkspaceRecords(records) {
  state.records = records;
  window.Payments?.refresh(records);
  if (state.view === 'setup') return;
  if (state.view === 'workflow' && current()) {
    // Refresh the workflow without discarding files the user is still selecting.
    setHeader();
    if ([...document.querySelectorAll('.document-panel input[type=file]')].some(input => input.files.length) || $('packagingCostForm')?.dataset.dirty) {
      const costForm = $('packagingCostForm');
      const series = $('seriesSummary');
      if (series) series.outerHTML = seriesSummary(current());
      if (costForm.dataset.dirty) {
        $('fullCostSummary').innerHTML = fullCostSummary(current(), Object.fromEntries(new FormData(costForm)));
        costForm.querySelector('button[type="submit"]').disabled = !Workspace.connected;
      }
      renderWorkflowTasks(current());
    }
    else workflow(current());
    return;
  }
  if (state.view === 'workflow') state.view = 'dashboard';
  const query = $('historyQuery')?.value;
  const focusId = document.activeElement?.id;
  render();
  if (query && $('historyQuery')) {
    $('historyQuery').value = query;
    searchHistory(query);
  }
  if (focusId === 'historyQuery' || focusId === 'remainingOrder') $(focusId)?.focus();
}

async function openOrder(record, filter = 'all') {
  state.active = record.id;
  state.workflowFilter = filter;
  state.view = 'workflow';
  setHeader();
  workflow(record);
  window.scrollTo({ top: 0, behavior: 'instant' });
  await Workspace.remember(record);
}

async function openOrderDetails(record) {
  rememberScreen();
  state.active = record.id;
  setHeader();
  setup(record.template, record);
  window.scrollTo({ top: 0, behavior: 'instant' });
  await Workspace.remember(record);
}

async function queueDocuments(record, packing = false) {
  const split = !packing && $('uploadMode')?.value === 'split';
  const inputs = split ? [...$('shipmentFiles').querySelectorAll('input')] : [$(packing ? 'packingFiles' : 'documentFiles')];
  const files = inputs.flatMap(input => [...input.files].map(file => {
    const category = packing ? 'invoice' : split ? input.dataset.category : $('documentType').value;
    const prefix = packing ? packingInvoicePrefix : split ? `[${input.dataset.warehouse}] ${record.workflow.document_types[category]} - ` : '';
    return { file, category, name: prefix + file.name };
  }));
  if (!files.length) throw new Error('Choose at least one file.');
  if (files.some(({file, name}) => file.size > 10485760 || name.length > 255)) {
    throw new Error('Use files up to 10 MiB and filenames up to 255 characters including any warehouse and document type prefix.');
  }
  if (Workspace.queuedDocumentBytes + files.reduce((total, {file}) => total + file.size, 0) > 41943040) {
    throw new Error('The document queue holds up to 40 MiB. Sync queued files before adding more.');
  }
  const targetId = $(packing ? 'packingTarget' : 'documentTarget')?.value;
  const target = targetId && documentTargets(record).find(item => item.ref === targetId);
  if (targetId && !target) throw new Error('This series item has changed. Reopen the order and select the upload target again.');
  const series_item = target && { ref: target.ref, revision: target.revision, position: target.position, model: target.model };
  const items = [];
  for (const {file, category, name} of files) {
    items.push({
      kind: 'document', id: crypto.randomUUID(), finishId: crypto.randomUUID(),
      command: { action: 'reserve_attachment', po_id: record.id, category, name, size: file.size,
        ...(series_item ? { series_item } : {}) },
      bytes: await WenuraVault.encodeFile(file), type: file.type || 'application/octet-stream'
    });
  }
  await Workspace.enqueue(items, () => { for (const input of inputs) input.value = ''; });
}

let documentPreviewUrl, documentPreviewSource;

function clearDocumentPreview() {
  if (documentPreviewUrl) URL.revokeObjectURL(documentPreviewUrl);
  documentPreviewUrl = undefined;
  documentPreviewSource = undefined;
  $('documentPreviewContent').replaceChildren();
  $('documentPreviewTitle').textContent = '';
  $('documentPreviewStatus').textContent = '';
  $('documentPreviewConnect').hidden = true;
  const download = $('documentPreviewDownload');
  download.hidden = true;
  download.removeAttribute('href');
  download.removeAttribute('download');
}

async function documentPreviewFormat(blob, filename) {
  const bytes = new Uint8Array(await blob.slice(0, 256).arrayBuffer());
  const header = String.fromCharCode(...bytes);
  if (header.startsWith('%PDF-')) return 'application/pdf';
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) return 'image/gif';
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') return 'image/webp';
  if (/\.(?:txt|csv|log)$/i.test(filename) && !bytes.includes(0)) return 'text/plain';
  return 'application/octet-stream';
}

async function viewDocument(record, id) {
  const file = record?.attachments?.find(attachment => attachment.id === id && (!attachment.status || attachment.status === 'ready'));
  if (!file) throw new Error('This document is no longer available.');
  clearDocumentPreview();
  documentPreviewSource = { orderId: record.id, documentId: id };
  $('documentPreviewTitle').textContent = file.original_name;
  $('documentPreview').showModal();
  await loadDocumentPreview(file);
}

async function loadDocumentPreview(file) {
  const dialog = $('documentPreview');
  const status = $('documentPreviewStatus');
  const connect = $('documentPreviewConnect');
  connect.hidden = true;
  status.textContent = 'Loading document…';
  try {
    const blob = await Workspace.download(file.object_key);
    const format = await documentPreviewFormat(blob, file.original_name);
    const textLimit = 256 * 1024;
    const text = format === 'text/plain' ? await blob.slice(0, textLimit).text() : null;
    if (!dialog.open) return;
    documentPreviewUrl = URL.createObjectURL(blob.slice(0, blob.size, format));
    const download = $('documentPreviewDownload');
    download.href = documentPreviewUrl;
    download.download = file.original_name;
    download.hidden = false;
    status.textContent = '';
    const content = $('documentPreviewContent');
    if (format === 'application/pdf') {
      if (navigator.pdfViewerEnabled === false) {
        status.textContent = 'This browser uses its PDF app to open the file. Use Download file below.';
        return;
      }
      const reader = document.createElement('iframe');
      reader.title = file.original_name;
      reader.src = documentPreviewUrl;
      content.append(reader);
    } else if (format.startsWith('image/')) {
      const image = document.createElement('img');
      image.alt = file.original_name;
      image.onerror = () => { status.textContent = 'This image could not be displayed. You can download the file below.'; };
      image.src = documentPreviewUrl;
      content.append(image);
    } else if (text !== null) {
      const preview = document.createElement('pre');
      preview.textContent = text;
      content.append(preview);
      if (blob.size > textLimit) status.textContent = 'Showing the first 256 KB. Download the file to read the rest.';
    } else {
      status.textContent = 'This file format opens in its own app. Use Download file below.';
    }
  } catch (error) {
    if (!dialog.open) return;
    status.textContent = error.message || 'Could not open the document.';
    connect.hidden = error.code !== 'DRIVE_AUTH';
  }
}

async function reconnectDocumentPreview() {
  const source = documentPreviewSource;
  if (!source) return;
  const dialog = $('documentPreview');
  const status = $('documentPreviewStatus');
  const connect = $('documentPreviewConnect');
  connect.hidden = true;
  status.textContent = 'Waiting for Google Drive authorization…';
  try {
    await Workspace.connectDrive();
  } catch (error) {
    if (dialog.open) {
      status.textContent = error.message || 'Could not connect to Google Drive.';
      connect.hidden = false;
      connect.focus();
    }
    return;
  }
  if (!dialog.open) return;
  const record = state.records.find(item => item.id === source.orderId);
  const file = record?.attachments?.find(attachment => attachment.id === source.documentId && (!attachment.status || attachment.status === 'ready'));
  if (file) await loadDocumentPreview(file);
  else status.textContent = 'This document is no longer available.';
}

async function manageDocument(record, trigger) {
  const id = trigger.dataset.documentDownload || trigger.dataset.documentRemove;
  const file = record.attachments.find(attachment => attachment.id === id);
  if (!file) return;
  if (trigger.dataset.documentDownload) {
    const blob = await Workspace.download(file.object_key);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.original_name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } else if (window.confirm(`Remove "${file.original_name}" from this purchase order?`)) {
    await Workspace.command({ action: 'remove_attachment', po_id: record.id, attachment_id: file.id });
  }
}

document.body.addEventListener('input', event => {
  if (event.target.id === 'historyQuery') searchHistory(event.target.value);
  const form = event.target.form;
  const record = current();
  if (form?.id === 'packagingCostForm' && record) {
    form.dataset.dirty = productCostFields(record).some(([key]) => form.elements[key].value !== form.elements[key].defaultValue) ? 'true' : '';
    $('packagingCostStatus').hidden = true;
    $('fullCostSummary').innerHTML = fullCostSummary(record, Object.fromEntries(new FormData(form)));
  }
});

document.body.addEventListener('submit', event => {
  const form = event.target;
  if (form.id !== 'packagingCostForm') return;
  event.preventDefault();
  const record = current();
  if (!record || Workspace.busy || !Workspace.connected) return;
  const status = $('packagingCostStatus');
  status.dataset.state = 'error';
  const fields = { packaging: {}, specifications: {} };
  if (form.dataset.currency !== record.currency) {
    status.textContent = 'The order currency changed. Reopen the workflow to review the amounts before saving.';
    status.hidden = false;
    return;
  }
  for (const [key, label] of productCostFields(record)) {
    const input = form.elements[key];
    if (input.value === input.defaultValue) continue;
    const value = input.value.trim();
    const amount = unitCost(value, record.currency);
    if (value && amount === null) {
      status.textContent = `${label} needs a per-unit amount in ${record.currency} with up to four decimal places.`;
      status.hidden = false;
      input.focus();
      return;
    }
    if (input.defaultValue !== String(record[key] ?? '')) {
      status.textContent = `${label} changed on another device. Reopen the workflow to review the saved cost.`;
      status.hidden = false;
      return;
    }
    const destination = key.startsWith('spec_') ? fields.specifications : fields.packaging;
    destination[key] = value ? `${record.currency} ${costAmount(amount)}` : '';
  }
  const changes = Object.entries({ ...fields.packaging, ...fields.specifications });
  if (!changes.length) {
    status.textContent = 'The displayed costs are already saved.';
    status.dataset.state = 'saved';
    status.hidden = false;
    return;
  }
  void Workspace.run(async () => {
    const saved = await Workspace.command({ action: 'edit', po_id: record.id, expected_revision: record.revision, fields });
    if (!saved || changes.some(([key, value]) => saved[key] !== value)) {
      throw new Error('Could not confirm the saved costs. Sync the order before trying again.');
    }
    for (const [key, value] of changes) form.elements[key].defaultValue = value;
    delete form.dataset.dirty;
  }, message => {
    const announcement = $('packagingCostStatus') || status;
    announcement.textContent = message;
    announcement.dataset.state = 'error';
    announcement.hidden = false;
  }).then(saved => {
    if (!saved || current()?.id !== record.id) return;
    const announcement = $('packagingCostStatus');
    if (announcement) {
      announcement.textContent = 'Product costs saved.';
      announcement.dataset.state = 'saved';
      announcement.hidden = false;
    }
  });
});

$('documentPreview').addEventListener('close', () => {
  if (!$('documentPreview').open) clearDocumentPreview();
});
$('documentPreviewConnect').onclick = () => void Workspace.run(reconnectDocumentPreview);

document.body.addEventListener('click', event => {
  const trigger = event.target.closest('#workspaceApp button, .sidebar button');
  if (!trigger || Workspace.busy) return;
  const { action, view, template: category, setup: newCategory, open } = trigger.dataset;
  const record = current();
  if (action === 'back') {
    void goBack();
  } else if (trigger.dataset.documentView) {
    const source = state.records.find(item => item.id === trigger.dataset.documentOrder);
    void Workspace.run(() => viewDocument(source, trigger.dataset.documentView));
  } else if (record && trigger.dataset.workflowFilter) {
    state.workflowFilter = trigger.dataset.workflowFilter;
    renderWorkflowTasks(record);
  } else if (view) {
    if (view === 'dashboard') previousScreens.length = 0;
    else if (state.view !== view) rememberScreen();
    state.active = null;
    state.view = view;
    render();
    window.scrollTo({top:0,behavior:'instant'});
  } else if (open) {
    const selected = state.records.find(item => item.id === open);
    if (selected) void Workspace.run(() => openOrderDetails(selected));
  } else if (record && action === 'open-workflow') {
    rememberScreen();
    void Workspace.run(() => openOrder(record));
  } else if (category || newCategory || action === 'setup' || action === 'new' || action === 'edit') {
    if (Workspace.connected) {
      rememberScreen();
      if (action !== 'edit') state.active = null;
      setHeader();
      setup(category || newCategory || (action === 'edit' ? record.template : 'charger'), action === 'edit' ? record : null);
      window.scrollTo({top:0,behavior:'instant'});
    }
    else void Workspace.run(() => { throw new Error('Connect to the internet to create or edit purchase order details.'); });
  } else if (record && (action === 'upload-documents' || action === 'upload-packing')) {
    void Workspace.run(() => queueDocuments(record, action === 'upload-packing'));
  } else if (record && (trigger.dataset.documentDownload || trigger.dataset.documentRemove)) {
    void Workspace.run(() => manageDocument(record, trigger));
  } else if (record && ['complete-product', 'reopen-product', 'delete-record'].includes(action)) {
    const targetAction = action === 'complete-product' ? 'complete' : action === 'reopen-product' ? 'reopen' : 'archive';
    const remaining = progress(record).flow.steps.length - progress(record).done;
    if (targetAction === 'complete' && !window.confirm(`Mark this product completed? ${remaining} unchecked steps will stay visible.`)) return;
    if (targetAction === 'archive') {
      if (window.Payments?.unpaid(record)) return alert('Settle outstanding invoices before archiving this PO.');
      if (Workspace.queued(record.id).length) {
        void Workspace.run(() => { throw new Error('Sync the pending workflow changes and files before removing this workflow.'); });
        return;
      }
      if (!Workspace.connected) {
        void Workspace.run(() => { throw new Error('Connect to the internet to remove this workflow.'); });
        return;
      }
      if (!window.confirm(`Remove workflow ${record.po} from the active workspace? The order, progress, and documents will be archived.`)) return;
    }
    void Workspace.run(async () => {
      await Workspace.command({ action: targetAction, po_id: record.id, expected_revision: record.revision,
        ...(targetAction === 'complete' ? { confirmed: true } : {}) });
      if (targetAction === 'archive') {
        previousScreens.length = 0;
        state.active = null;
        state.view = 'dashboard';
        render();
      }
    });
  }
});

document.body.addEventListener('change', event => {
  if (event.target.id === 'uploadMode') {
    const split = event.target.value === 'split';
    const previous = $(split ? 'standardFiles' : 'shipmentFiles');
    if ([...previous.querySelectorAll('input')].some(input => input.files.length)) {
      event.target.value = split ? 'standard' : 'split';
      window.alert('Upload or clear the selected files before switching modes.');
      return;
    }
    $('standardFiles').hidden = split;
    $('shipmentFiles').hidden = !split;
    return;
  }
  const field = event.target;
  if (field.id === 'remainingOrder') {
    const selected = state.records.find(record => record.id === field.value);
    if (selected) {
      rememberScreen();
      void Workspace.run(() => openOrder(selected, 'remaining'));
    }
    return;
  }
  if (field.id === 'historyRecord') {
    const record = state.records.find(item => item.id === field.value);
    if (record) void Workspace.run(() => openOrderDetails(record));
    return;
  }
  const record = current();
  if (!record) return;
  if (field.matches('[data-step]')) {
    const step = field.dataset.step;
    const expected = Boolean(record.done[step]);
    const marked = field.checked;
    field.checked = expected;
    void Workspace.run(() => Workspace.enqueue([{
      kind: 'step', id: crypto.randomUUID(),
      command: { action: 'set_step', po_id: record.id, step_id: step, marked, expected_marked: expected }
    }]));
  } else if (field.form?.id !== 'packagingCostForm' && field.closest('.packaging-selections') && field.name.startsWith('packaging_')) {
    const value = field.value;
    field.value = record[field.name] || '';
    void Workspace.run(() => Workspace.command({ action: 'edit', po_id: record.id,
      expected_revision: record.revision, fields: { packaging: { [field.name]: value } } }));
  }
});

// Move the existing controls so keyboard order follows their visual position.
function positionWorkspaceControls() {
  const controls = $('workspaceControls');
  const dock = $('workspaceDock');
  const dashboardVisible = !$('workspaceApp').hidden && Boolean($('screen').querySelector('.overview-dashboard'));
  if (dashboardVisible && controls.parentElement !== dock) dock.append(controls);
  if (!dashboardVisible && controls.parentElement === dock) $('syncNotice').after(controls);
  controls.querySelector('.workspace-signal').toggleAttribute('hidden', !dashboardVisible);
  $('syncNotice').hidden = !dashboardVisible || controls.dataset.mode !== 'attention';
}
const workspaceLayout = new MutationObserver(positionWorkspaceControls);
workspaceLayout.observe($('screen'), {childList:true});
workspaceLayout.observe($('workspaceApp'), {attributeFilter:['hidden']});
workspaceLayout.observe($('workspaceControls'), {attributeFilter:['data-mode']});
positionWorkspaceControls();
void Workspace.start();
