(function (root) {
  const defaults = {
    name: '', supplier: '', brand: 'OMS', currency: 'USD', unit_price: null, moq: null, quantity: null,
    manufacturing_country: '', destination: 'Sri Lanka', deadline: null, previously_produced: false,
    production_date: null, blocker: '', packaging_details: '', specifications: {}, packaging: {}
  };
  const workflow = category => root.WenuraSparkCatalogue[category];
  const year = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Colombo', year: 'numeric' });
  const error = (message, code) => Object.assign(new Error(message), { code });
  const fieldMap = (value, transform) => Object.fromEntries(Object.entries(value).map(([key, item]) => [key, transform(item)]));
  function encode(value) {
    if (value === null) return { nullValue: null };
    if (typeof value === 'boolean') return { booleanValue: value };
    if (typeof value === 'string') return { stringValue: value };
    if (Number.isSafeInteger(value)) return { integerValue: String(value) };
    if (Number.isFinite(value)) return { doubleValue: value };
    return { mapValue: { fields: fieldMap(value, encode) } };
  }
  function decode(value) {
    if ('mapValue' in value) return fieldMap(value.mapValue.fields || {}, decode);
    if ('integerValue' in value) return Number(value.integerValue);
    return Object.values(value)[0];
  }

  function connect({ config, request, headers, session, record }) {
    const name = 'projects/' + config.projectId + '/databases/(default)/documents';
    const base = (config.emulators?.firestore || 'https://firestore.googleapis.com') + '/v1/' + name;
    const api = async (path, data) => request(base + path, data === undefined
      ? { headers: await headers() }
      : { method: 'POST', headers: { ...await headers(), 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    const get = async path => {
      try {
        const doc = await api('/' + path);
        return { data: fieldMap(doc.fields || {}, decode), updateTime: doc.updateTime };
      } catch (cause) {
        if (cause.status === 404) return { data: null };
        throw cause;
      }
    };
    async function list(path) {
      const rows = [];
      let token;
      do {
        const response = await api('/' + path + '?pageSize=100' + (token ? '&pageToken=' + encodeURIComponent(token) : ''));
        rows.push(...(response.documents || []).map(doc => fieldMap(doc.fields || {}, decode)));
        token = response.nextPageToken;
      } while (token);
      return rows;
    }
    const write = (path, data, current = {}) => ({
      update: { name: name + '/' + path, fields: fieldMap(data, encode) },
      currentDocument: current.updateTime ? { updateTime: current.updateTime } : { exists: false }
    });
    const commit = writes => api(':commit', { writes });
    const orderPath = id => 'sparkOrders/' + id;
    const seriesPath = (id, revision) => orderPath(id) + '/series/' + revision + '/items';
    const attachmentPath = (po, id) => orderPath(po) + '/attachments/' + id;
    const counterPath = key => 'sparkCounters/' + key;
    const number = (key, sequence) => key + '-' + String(sequence).padStart(4, '0');
    const drive = root.WenuraDrive.create(config.driveClientId, async () => (await session())?.user.email);

    async function prepare(id, command, batch) {
      if (command.action === 'create' && (typeof command.fields?.name !== 'string' || !command.fields.name.trim())) {
        throw error('Enter a product, model or series name before saving.', 'INVALID_ARGUMENT');
      }
      const receiptPath = 'sparkRequests/' + id;
      const receipt = (await get(receiptPath)).data;
      const signature = JSON.stringify(command);
      if (receipt) {
        if (receipt.signature !== signature) throw error('This request ID belongs to another operation.', 'INVALID_ARGUMENT');
        return receipt.result;
      }
      const create = command.action === 'create';
      const path = orderPath(create ? id : command.po_id);
      const current = create ? {} : await get(path);
      const now = new Date();
      let po;
      let revisionCheck = { path, updateTime: current.updateTime };
      const writes = [];
      const { series_items, ...fields } = command.fields || {};
      if (create) {
        const flow = workflow(command.category);
        const key = flow.prefix + '-' + year.format(now);
        const counter = await get(counterPath(key));
        revisionCheck = { path: counterPath(key), updateTime: counter.updateTime };
        const sequence = (counter.data?.sequence || 0) + 1;
        po = { ...defaults, ...fields, id, category: command.category, workflow_id: flow.id,
          po_number: number(key, sequence), counter_key: key, sequence, revision: 1, steps: {},
          completed_at: null, archived_at: null, created_at: now.toISOString() };
        writes.push(write(counterPath(key), { sequence, po_id: id }, counter));
      } else {
        po = current.data;
        if (!po || po.archived_at) throw error('Purchase order not found.', 'NOT_FOUND');
        if (command.action === 'set_step') {
          if (Boolean(po.steps[command.step_id]) !== command.expected_marked) throw error('Workflow mark changed on another device.', 'ABORTED');
          po.steps[command.step_id] = command.marked;
        } else {
          if (command.expected_revision !== po.revision) throw error('PO revision conflict.', 'ABORTED');
          if (command.action === 'edit') {
            const { specifications, packaging, ...sharedFields } = fields;
            Object.assign(po, sharedFields);
            po.specifications = { ...po.specifications, ...specifications };
            po.packaging = { ...po.packaging, ...packaging };
          } else if (command.action === 'complete') po.completed_at ??= now.toISOString();
          else if (command.action === 'reopen') po.completed_at = null;
          else if (command.action === 'archive') po.archived_at = now.toISOString();
        }
        po.revision++;
      }
      if (series_items !== undefined && ['create', 'edit'].includes(command.action)) {
        const invalid = root.WenuraSeries.validate(po.category, po.name, series_items);
        if (invalid) throw error(invalid, 'INVALID_ARGUMENT');
        po.series_count = series_items.length;
        po.series_revision = series_items.length ? id : null;
        series_items.forEach((item, position) => {
          writes.push(write(seriesPath(po.id, id) + '/' + position, { ...item, position }));
        });
      } else if (po.series_count && !po.name.trim()) {
        throw error('Enter a name for the product series.', 'INVALID_ARGUMENT');
      }
      po.updated_at = now.toISOString();
      po.last_request = id;
      const result = { po_id: po.id, po_number: po.po_number, revision: po.revision };
      const { action, step_id = '', marked = false, expected_marked = false, confirmed = false } = command;
      writes.push(write(path, po, current), write(receiptPath, {
        signature, result, action, step_id, marked, expected_marked, confirmed
      }));
      if (batch) { batch.push(...writes); return result; }
      await commit(writes).catch(async cause => {
        cause.retryCommit = ['ABORTED','FAILED_PRECONDITION','ALREADY_EXISTS'].includes(cause.code);
        if (cause.code === 'PERMISSION_DENIED') {
          const latest = await get(revisionCheck.path);
          cause.retryCommit = latest.updateTime !== revisionCheck.updateTime || Boolean((await get(receiptPath)).data);
        }
        throw cause;
      });
      return result;
    }

    async function mutate(id, command) {
      if (command.action === 'remove_attachment') {
        const path = attachmentPath(command.po_id, command.attachment_id);
        const current = await get(path);
        if (!current.data) throw error('Document not found.', 'NOT_FOUND');
        if (current.data.status !== 'removed') {
          await commit([write(path, { ...current.data, status: 'removed' }, current)]);
        }
        return { po_id: command.po_id };
      }
      for (let attempt = 0; ; attempt++) {
        try { return await prepare(id, command); }
        catch (cause) {
          if (!cause.retryCommit || attempt === 4) throw cause;
          await new Promise(resolve => setTimeout(resolve, 35 * (attempt + 1) + Math.random() * 35));
        }
      }
    }

    return {
      stockPacking: async () => JSON.parse((await get('sparkCatalogue/nanshaPacking20261226')).data?.lines || '{}'),
      stockHistory: () => list('nanshaMoves'),
      async postStock(move) {
        const path = 'nanshaBalances/' + move.sku;
        const previous = await get(path);
        const before = previous.data?.qty ?? 0;
        if (before !== move.before) throw new Error('Stock changed. Refresh before posting.');
        const qty = before + (move.kind === 'IN' ? move.qty : -move.qty);
        if (qty < 0 || !Number.isSafeInteger(qty)) throw new Error('Invalid balance.');
        await commit([
          write(path, { qty, last: move.id }, previous),
          write('nanshaMoves/' + move.id, move)
        ]);
      },
      async catalogue() {
        const access = await get('sparkCatalogue/charger');
        if (!access.data) throw new Error('The Wenura workflow catalogue has not been installed in Firestore.');
        drive.prime?.();
      },
      async supplierChoices() {
        const { data } = await get('sparkCatalogue/suppliers');
        return Object.values(data?.choices || {})
          .filter(choice => typeof choice === 'string' && choice.length > 0 && choice.length <= 120)
          .sort((first, second) => first.localeCompare(second));
      },
      async previewPoNumber(category) {
        const key = workflow(category).prefix + '-' + year.format(new Date());
        return number(key, ((await get(counterPath(key))).data?.sequence || 0) + 1);
      },
      async orders(id) {
        const rows = id ? [(await get(orderPath(id))).data] : await list('sparkOrders');
        return Promise.all(rows.filter(po => po && !po.archived_at)
          .sort((a, b) => b.created_at.localeCompare(a.created_at)).map(async po => {
            const flow = workflow(po.category);
            const [files, itemRows] = await Promise.all([
              list(orderPath(po.id) + '/attachments'),
              po.series_revision ? list(seriesPath(po.id, po.series_revision)) : []
            ]);
            const series_items = itemRows.sort((a, b) => a.position - b.position)
              .map(({ position, ...item }) => ({ ...item, item_id: root.WenuraSeries.itemId(item, po.series_revision, position) }));
            return record({ ...po, workflow: { ...root.Workflow.templates[po.category], ...flow, category: po.category },
              series_items, attachments: files.filter(file => file.status === 'ready') });
          }));
      },
      async recordGroup(edits) {
        const writes=[];
        for(const edit of edits) {
          if(edit.action!=='edit'||!edit.fields.payment_plan) throw Error('Invalid invoice edit.');
          await prepare(crypto.randomUUID(),edit,writes);
        }
        if(writes.length!==2*edits.length || !writes.length) throw Error('Payment edit conflict.');
        // Every PO and its revision receipt must succeed in one Firestore commit.
        await commit(writes);
      },
      mutate,
      connectDrive: () => drive.authorize(),
      clearDrive: () => drive.clear(),
      download: key => drive.download(key),
      async submit(item) {
        if (item.kind === 'step') return mutate(item.id, item.command);
        const { po_id: po, category, name: original_name, size: byte_size, series_item } = item.command;
        const invoiceId=item.command.invoice_id;
        async function linkInvoice(writes) {
          const order=(await get(orderPath(po))).data;
          if(!order||order.archived_at||category!=='invoice') throw error('Invalid invoice order.', 'INVALID_ARGUMENT');
          const list=JSON.parse(order.payment_plan||'[]');
          const matches=list.filter(i=>i.id===invoiceId);
          if(matches.length!==1) throw error('Invoice changed. Check the PO before retrying.', 'INVALID_ARGUMENT');
          const invoice=matches[0];
          invoice.documentIds=[...new Set([...(invoice.documentIds||[]),item.id])];
          const command={action:'edit',po_id:po,expected_revision:order.revision,fields:{payment_plan:JSON.stringify(list)}};
          if(JSON.stringify(command).length>50000) throw error('Invoice history limit reached.', 'INVALID_ARGUMENT');
          await prepare(item.finishId,command,writes);
          if(writes.length!==2) throw error('Invoice link conflict.', 'INVALID_ARGUMENT');
        }
        const path = attachmentPath(po, item.id);
        let saved = await get(path);
        if (!saved.data) {
          const object_key = await drive.reserve();
          try {
            await commit([write(path, { id: item.id, category, original_name, byte_size, object_key, status: 'pending',
              ...(series_item ? { series_item } : {}) })]);
          } catch (cause) {
            if (!['ALREADY_EXISTS','FAILED_PRECONDITION'].includes(cause.code)) throw cause;
          }
          saved = await get(path);
        }
        const reservedTarget = saved.data?.series_item;
        const matchesTarget = series_item
          ? ['ref', 'revision', 'position', 'model'].every(key => reservedTarget?.[key] === series_item[key])
          : !reservedTarget;
        if (!saved.data || saved.data.status === 'removed' || !matchesTarget || saved.data.original_name !== original_name ||
          saved.data.byte_size !== byte_size || saved.data.category !== category) throw error('Document reservation conflict.', 'ABORTED');
        if (saved.data.status !== 'ready') {
          const blob = root.WenuraVault.decodeFile(item.bytes, item.type);
          await drive.upload(saved.data.object_key, item.id, blob);
          const writes=[];
          if(invoiceId) await linkInvoice(writes);
          writes.push(write(path, { ...saved.data, status: 'ready' }, saved));
          await commit(writes);
        }
      }
    };
  }
  root.WenuraSpark = { connect };
})(globalThis);
