const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mutate } = require('./functions/commands');
const { flows } = require('./functions/catalogue.json');

function fixture() {
  const stored = new Map();
  const changes = new Map();
  const collection = prefix => ({ doc: id => ({ id, path: prefix + id, collection: name => collection(prefix + id + '/' + name + '/') }) });
  const db = { collection: name => collection(name + '/'), async runTransaction(callback) {
    changes.clear();
    const stage = (ref, data) => changes.set(ref.path, structuredClone(data));
    const result = await callback({
      get: async ref => {
        assert.equal(changes.size, 0, 'Firestore transaction reads must precede writes');
        return { data: () => structuredClone(stored.get(ref.path)) };
      },
      set: stage,
      create: (ref, data) => {
        assert.equal(stored.has(ref.path), false);
        stage(ref, data);
      }
    });
    for (const [key, data] of changes) stored.set(key, data);
    return result;
  }};
  let metadata;
  const bucket = { file: () => ({ getMetadata: async () => {
    if (!metadata) throw Object.assign(new Error('Missing object'), { code: 404 });
    return [metadata];
  } }) };
  const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
  return {
    stored,
    setMetadata: value => { metadata = value; },
    command: (command, id = randomUUID()) => mutate({ db, bucket, fail }, 'owner-test', id, command)
  };
}

test('OTHERS brand is restricted to the others category', async () => {
  const { command, stored } = fixture();
  const order = { action: 'create', category: 'others', fields: { name: 'X1', brand: 'OTHERS' } };
  await command(order);
  assert.ok([...stored.values()].some(row => row.category === 'others' && row.brand === 'OTHERS'));
  await assert.rejects(command({ ...order, category: 'charger' }), { code: 'invalid-argument' });
});

test('Firebase commands retain PO numbering and replay successful requests', async () => {
  const { command, stored } = fixture();
  const id = randomUUID();
  const create = { action: 'create', category: 'charger', fields: { name: 'Charger' } };
  const first = await command(create, id);
  assert.match(first.po_number, /^CHG-\d{4}-0001$/);
  assert.deepEqual(await command(create, id), first);
  await assert.rejects(command({ ...create, fields: { name: 'Different' } }, id), { code: 'invalid-argument' });
  await assert.rejects(command({ ...create, fields: { quantity: -1 } }), { code: 'invalid-argument' });
  assert.match((await command(create)).po_number, /-0002$/);
  assert.match((await command({ ...create, category: 'tws' })).po_number, /^TWS-\d{4}-0001$/);
  assert.equal(stored.get('orders/' + first.po_id).name, 'Charger');
});

test('Firebase commands validate marks, revision conflicts and attachment finalization', async () => {
  const { command, setMetadata } = fixture();
  const created = await command({ action: 'create', category: 'charger' });
  const po_id = created.po_id;
  const step = { action: 'set_step', po_id, step_id: flows.charger.definition.steps.at(-1).id, marked: true, expected_marked: false };
  await assert.rejects(command({ ...step, step_id: 'invalid-step' }), { code: 'invalid-argument' });
  await command(step);
  await assert.rejects(command(step), { code: 'aborted' });
  await assert.rejects(command({ action: 'edit', po_id, expected_revision: created.revision, fields: {} }), { code: 'aborted' });
  const { attachment } = await command({ action: 'reserve_attachment', po_id, category: 'invoice', name: 'invoice.pdf', size: 4 });
  const finalize = { action: 'finalize_attachment', po_id, attachment_id: attachment.id };
  const request = randomUUID();
  await assert.rejects(command(finalize, request), { code: 'failed-precondition' });
  setMetadata({ size: '4', generation: '1', md5Hash: 'test-checksum' });
  const ready = await command(finalize, request);
  assert.equal(ready.attachment.status, 'ready');
  assert.deepEqual(await command(finalize, request), ready);
});
