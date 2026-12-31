const { flows } = require('./catalogue.json');
const { isDeepStrictEqual } = require('node:util');

const limits = { payment_plan: 100000, name: 120, supplier: 120, manufacturing_country: 80, blocker: 1000, packaging_details: 160 };
const choices = {
  brand: ['OMS','EXPERT','ONESAM','HOTTU'],
  currency: ['USD','LKR','AED','CNY','Other'],
  destination: ['Sri Lanka','UAE','Other']
};
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const plain = value => value && Object.getPrototypeOf(value) === Object.prototype;
const text = (value, max) => typeof value === 'string' && value.length <= max;
const MAX_FILE = 10 * 1024 * 1024;
const yearFormat = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Colombo', year: 'numeric' });
const counterKey = (flow, at) => flow.prefix + '-' + yearFormat.format(at);
const formatNumber = (key, number) => key + '-' + String(number).padStart(4, '0');

async function previewPoNumber(category, readCounter, fail) {
  const flow = Object.hasOwn(flows, category) && flows[category];
  if (!flow) fail('invalid-argument', 'Unknown workflow category.');
  const key = counterKey(flow, new Date());
  return formatNumber(key, (await readCounter(key) ?? 0) + 1);
}
const defaults = {
  name: '', supplier: '', brand: 'OMS', currency: 'USD', unit_price: null, moq: null, quantity: null,
  manufacturing_country: '', destination: 'Sri Lanka', deadline: null, previously_produced: false,
  production_date: null, blocker: '', packaging_details: '', specifications: {}, packaging: {}
};

function updateFields(order, fields, flow, fail) {
  if (!plain(fields)) fail('invalid-argument', 'Invalid PO fields.');
  for (const [key, value] of Object.entries(fields)) {
    if (Object.hasOwn(limits, key) && text(value, limits[key])) order[key] = value;
    else if (key === 'brand' && order.category === 'others' && value === 'OTHERS') order.brand = value;
    else if (Object.hasOwn(choices, key) && choices[key].includes(value)) order[key] = value;
    else if (['specifications','packaging'].includes(key) && plain(value) && Object.entries(value)
      .every(([name, entry]) => flow.definition[key].includes(name) && text(entry, 160))) {
      order[key] = { ...order[key], ...value };
    } else if (['moq','quantity'].includes(key) && (value === null || (Number.isSafeInteger(value) && value > 0))) order[key] = value;
    else if (key === 'unit_price' && (value === null || (typeof value === 'number' && value >= 0 && value < 1e14 &&
      /^\d+(\.\d{1,2})?$/.test(String(value))))) order[key] = value;
    else if (key === 'previously_produced' && typeof value === 'boolean') order[key] = value;
    else if (['deadline','production_date'].includes(key) && (value === null || (typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(value) && !isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value + 'T')))) order[key] = value;
    else fail('invalid-argument', 'Invalid PO field: ' + key);
  }
  if (order.specifications.spec_product_type === 'TWS' &&
    !['WITH BUDS','WITHOUT BUDS'].includes(order.specifications.spec_tws_bud_configuration)) {
    fail('invalid-argument', 'Select the TWS bud configuration.');
  }
}

async function mutate({ db, bucket, fail }, uid, requestId, command) {
  if (!uuid(requestId) || !plain(command)) fail('invalid-argument', 'Invalid request.');
  const { action, po_id: poId, attachment_id: attachmentId } = command;
  const creating = action === 'create';
  if (!creating && !uuid(poId)) fail('invalid-argument', 'Invalid PO ID.');
  if (['finalize_attachment','remove_attachment'].includes(action) && !uuid(attachmentId)) {
    fail('invalid-argument', 'Invalid attachment ID.');
  }
  if (!['create','edit','set_step','complete','reopen','archive','reserve_attachment','finalize_attachment','remove_attachment'].includes(action)) {
    fail('invalid-argument', 'Unknown purchasing action.');
  }
  const orderRef = db.collection('orders').doc(creating ? requestId : poId);
  const requestRef = db.collection('requests').doc(requestId);
  const at = new Date();
  return db.runTransaction(async tx => {
    const previous = (await tx.get(requestRef)).data();
    if (previous) {
      if (previous.uid !== uid || !isDeepStrictEqual(previous.command, command)) {
        fail('invalid-argument', 'Request ID already used for another operation.');
      }
      return previous.result;
    }
    let order;
    let attachment;
    let attachmentRef;
    if (creating) {
      const flow = Object.hasOwn(flows, command.category) && flows[command.category];
      if (!flow) fail('invalid-argument', 'Unknown workflow category.');
      const key = counterKey(flow, at);
      const counter = db.collection('poCounters').doc(key);
      const number = ((await tx.get(counter)).data()?.lastNumber ?? 0) + 1;
      const po_number = formatNumber(key, number);
      order = { ...defaults, id: orderRef.id, workflow_id: flow.id, category: command.category, po_number,
        steps: {}, revision: 1, completed_at: null, archived_at: null, created_at: at.toISOString() };
      updateFields(order, command.fields === undefined ? {} : command.fields, flow, fail);
      tx.set(counter, { lastNumber: number });
      tx.create(db.collection('poNumbers').doc(po_number), { poId: orderRef.id });
    } else {
      order = (await tx.get(orderRef)).data();
      if (!order || order.archived_at) fail('not-found', 'Purchase order not found.');
      const flow = Object.hasOwn(flows, order.category) && flows[order.category];
      if (!flow || flow.id !== order.workflow_id) fail('failed-precondition', 'Workflow version unavailable.');
      if (['edit','complete','reopen','archive'].includes(action) && command.expected_revision !== order.revision) {
        fail('aborted', 'PO revision conflict.');
      }
      if (action === 'edit') updateFields(order, command.fields, flow, fail);
      if (action === 'set_step') {
        if (typeof command.marked !== 'boolean' || typeof command.expected_marked !== 'boolean' ||
          !flow.definition.steps.some(step => step.id === command.step_id)) fail('invalid-argument', 'Invalid workflow mark.');
        if (Boolean(order.steps[command.step_id]) !== command.expected_marked) fail('aborted', 'Workflow mark changed on another device.');
        order.steps[command.step_id] = command.marked;
      }
      if (action === 'complete') {
        if (command.confirmed !== true) fail('invalid-argument', 'Confirm completion first.');
        order.completed_at ??= at.toISOString();
      }
      if (action === 'reopen') order.completed_at = null;
      if (action === 'archive') order.archived_at = at.toISOString();
      if (action === 'reserve_attachment') {
        if (!Object.hasOwn(flow.definition.document_types, command.category) || !text(command.name, 255) || !command.name ||
          !Number.isInteger(command.size) || command.size < 0 || command.size > MAX_FILE) fail('invalid-argument', 'Invalid document metadata.');
        attachmentRef = orderRef.collection('attachments').doc(requestId);
        attachment = { id: requestId, category: command.category, original_name: command.name,
          byte_size: command.size, object_key: poId + '/' + requestId, status: 'pending' };
      }
      if (['finalize_attachment','remove_attachment'].includes(action)) {
        attachmentRef = orderRef.collection('attachments').doc(attachmentId);
        attachment = (await tx.get(attachmentRef)).data();
        if (!attachment || attachment.status === 'removed') fail('not-found', 'Document not found.');
        if (action === 'finalize_attachment') {
          const [metadata] = await bucket.file('purchasing/' + attachment.object_key).getMetadata()
            .catch(error => { if (Number(error.code) === 404) return []; throw error; });
          if (!metadata || Number(metadata.size) !== attachment.byte_size) {
            fail('failed-precondition', 'Document transfer incomplete.');
          }
          attachment.status = 'ready';
          attachment.generation = String(metadata.generation);
          attachment.checksum = metadata.md5Hash || null;
        } else attachment.status = 'removed';
      }
      order.revision++;
    }
    order.updated_at = at.toISOString();
    if (attachmentRef) tx.set(attachmentRef, attachment);
    tx.set(orderRef, order);
    const result = { po_id: order.id, po_number: order.po_number, revision: order.revision };
    if (attachment) result.attachment = attachment;
    tx.create(requestRef, { uid, command, result, at });
    tx.create(orderRef.collection('events').doc(requestId), { uid, command, at });
    return result;
  });
}

module.exports = { mutate, previewPoNumber, uuid, MAX_FILE };
