function stockTotals(rows) {
  const totals = new Map();
  for (const m of rows) {
    const item = totals.get(m.sku) || {sku:m.sku, IN:0, OUT:0, balance:0};
    if(m.kind==='IN' && m.ref.startsWith('Snapshot ')) item.item=m.ref.split(' | ')[1];
    item[m.kind] += m.qty;
    item.balance = item.IN - item.OUT;
    totals.set(m.sku, item);
  }
  return totals;
}

function checkMovement(rows, move) {
  if (!Number.isSafeInteger(move.qty) || move.qty <= 0) return 'Enter whole pieces above zero.';
  const same = rows.filter(m => m.sku === move.sku);
  if (same.some(m => m.kind === move.kind && m.ref.toUpperCase() === move.ref.toUpperCase() && m.party.toUpperCase() === move.party.toUpperCase()))
    return 'This SKU and reference already exist for that movement and supplier or destination. Check history.';
  let qty = 0;
  for (const m of [...same, move].sort((a,b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind))) {
    qty += m.kind === 'IN' ? m.qty : -m.qty;
    if (qty < 0) return 'Insufficient stock on ' + m.date + '. Check dates and quantities.';
  }
}

async function showNansha() {
  highlightNavigation('stock');
  $('recordTitle').textContent = 'Nansha warehouse';
  $('recordMeta').textContent = 'Physical stock in pieces · Online only';
  $('screen').innerHTML = `<section class="panel" id="nansha">
    <div class="panel-head"><h2>Stock on hand</h2><button class="secondary" id="reloadStock">Refresh</button></div>
    <p role="status">Loading warehouse history.</p><div id="stockBody"></div></section>`;
  const panel = $('nansha'), status = panel.querySelector('p');
  $('reloadStock').onclick = showNansha;
  let rows;
  try { rows = await Workspace.stockHistory(); }
  catch { status.textContent = 'Stock unavailable. Check your connection and warehouse access, then refresh.'; return; }
  if (!panel.isConnected) return;
  const totals = stockTotals(rows);
  const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
  status.textContent = 'Record only goods received or dispatched at Nansha. For existing stock, enter IN with "Opening count" as supplier and a count reference.';
  $('stockBody').innerHTML = `
    <style>
      #nansha form{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(170px,100%),1fr));gap:14px;align-items:end;margin:18px 0}
      #nansha label{display:grid;gap:6px}
      #nansha .ledger{overflow:auto;max-height:390px;margin:14px 0 26px}
      #nansha table{width:100%;border-collapse:collapse;white-space:nowrap}
      #nansha :is(td,th){text-align:left;padding:11px;border-bottom:1px solid #899baa44}
      #nansha td:last-child{font-weight:700}
    </style>
    <details id="opening"><summary>Import opening ledger</summary>
    <p>Paste tab-separated lines in this order: SKU, supplier, item, IN, OUT, balance, receipt reference, then destination, freight, mark and quantity for each shipment. Dates represent the snapshot only. Use once on an empty ledger.</p>
    <label>Snapshot date<input id="asOf" type="date" max="${today}" required></label>
    <textarea id="ledgerText" aria-label="Opening ledger" rows="4" style="width:100%"></textarea>
    <button class="secondary" id="previewOpening">Review import</button><p role="status" id="openingStatus"></p></details>
    <label>Search SKU, supplier, item or mark<input id="stockSearch" placeholder="Search inventory and history"></label>
    <h3 id="stockCount"></h3><div class="ledger" id="balances"></div>
    <h2>Record movement</h2>
    <form>
      <label>Movement<select name="kind"><option>IN</option><option>OUT</option></select></label>
      <label>Date in China<input type="date" name="date" value="${today}" max="${today}" required></label>
      <label>SKU incl. variant<input name="sku" list="stockCodes" maxlength="80" pattern="[a-zA-Z0-9][a-zA-Z0-9._\\-]*" placeholder="MODEL-BLACK" required></label>
      <datalist id="stockCodes">${[...totals.keys()].map(k=>`<option value="${esc(k)}"></option>`).join('')}</datalist>
      <label>Pieces<input type="number" name="qty" min="1" required></label>
      <label id="stockParty"></label>
      <label>PO / receipt / cargo ref<input name="ref" maxlength="120" required></label>
      <button class="primary">Review &amp; save</button>
    </form>
    <div role="alert"></div><h2>Movement history</h2><div class="ledger" id="movements"></div>`;
  $('opening').hidden = rows.some(m=>!m.ref.startsWith('Snapshot '));
  $('previewOpening').onclick = async () => {
    const output = $('openingStatus'), button = $('previewOpening');
    try {
      const date = $('asOf').value;
      if (!date || !$('asOf').checkValidity()) throw Error('Check snapshot date.');
      const moves = openingLedger($('ledgerText').value, date);
      const saved = new Set(rows.map(m=>JSON.stringify([m.date,m.sku,m.kind,m.party,m.qty,m.ref,m.before])));
      const pending = moves.filter(m=>!saved.delete(JSON.stringify([m.date,m.sku,m.kind,m.party,m.qty,m.ref,m.before])));
      if (saved.size) throw Error('Existing movements differ. Import blocked.');
      const sum = kind=>moves.reduce((n,m)=>n+(m.kind===kind?m.qty:0),0);
      const summary = date+' · '+stockTotals(moves).size+' SKUs · IN '+sum('IN')+' · OUT '+sum('OUT')+' · On hand '+(sum('IN')-sum('OUT'))+' · '+pending.length+' new entries';
      output.textContent = summary;
      if (!pending.length || !confirm(summary+' — Save this opening ledger?')) return;
      button.disabled = true;
      let done = 0;
      for (const move of pending) {
        await Workspace.postStock({...move,id:crypto.randomUUID()});
        output.textContent = 'Saved '+(++done)+' of '+pending.length;
      }
      if(panel.isConnected) await showNansha();
    } catch(e) { output.textContent = button.disabled ? 'Import interrupted. Refresh and review the same ledger to resume.' : e.message; }
  };
  const form = panel.querySelector('form'), alertBox = panel.querySelector('[role=alert]');
  const kind = form.elements.kind;
  kind.onchange = () => {
    $('stockParty').innerHTML = kind.value === 'IN' ? 'Supplier<input name="party" maxlength="120" required>' :
      'Destination<select name="party" required><option value="">Choose country</option><option>Sri Lanka</option><option>UAE</option></select>';
  };
  kind.onchange();
  function table(headers, data) {
    const row = (cells,tag) => '<tr>'+cells.map(v=>`<${tag}>${esc(v)}</${tag}>`).join('')+'</tr>';
    return data.length ? '<table><thead>'+row(headers,'th')+'</thead><tbody>'+data.map(r=>row(r,'td')).join('')+'</tbody></table>' : 'No matching records.';
  }
  rows.sort((a,b)=>b.date.localeCompare(a.date));
  const search = $('stockSearch');
  search.oninput = () => {
    const query = search.value.trim().toUpperCase();
    const matches = new Set(rows.filter(m=>[m.sku,m.party,m.ref].join(' ').toUpperCase().includes(query)).map(m=>m.sku));
    const match = m => matches.has(m.sku);
    const items = [...totals.values()].filter(match).sort((a,b)=>a.sku.localeCompare(b.sku));
    $('stockCount').textContent = items.reduce((sum,m)=>sum+m.balance,0).toLocaleString()+' pcs · '+items.filter(m=>m.balance>0).length+' in stock / '+items.length+' lines';
    const total = k=>items.reduce((n,m)=>n+m[k],0).toLocaleString();
    $('stockCount').textContent += ' · IN '+total('IN')+' · OUT '+total('OUT');
    const destination = name=>rows.filter(m=>match(m)&&m.kind==='OUT'&&m.party===name).reduce((sum,m)=>sum+m.qty,0).toLocaleString();
    $('stockCount').textContent += ' (Sri Lanka '+destination('Sri Lanka')+' · UAE '+destination('UAE')+')';
    $('balances').innerHTML = table(['SKU','Item','Total IN','Total OUT','On hand'],items.map(m=>[m.sku,m.item||'',m.IN,m.OUT,m.balance]));
    $('movements').innerHTML = table(['Date / snapshot','SKU','Movement','Supplier / destination','Reference','Pieces'],rows.filter(match).map(m=>[m.date,m.sku,m.kind,m.party,m.ref,m.qty]));
  };
  search.oninput();
  form.onsubmit = async event => {
    event.preventDefault();
    const m = Object.fromEntries(new FormData(form));
    m.sku = m.sku.toUpperCase();
    m.qty = Number(m.qty);
    m.ref = m.ref.trim();
    m.party = m.party.trim();
    m.before = totals.get(m.sku)?.balance ?? 0;
    alertBox.textContent = !m.ref || !m.party ? 'Enter a supplier or destination and reference.' : checkMovement(rows,m) || '';
    if (alertBox.textContent) return;
    const after = m.before + (m.kind === 'IN' ? m.qty : -m.qty);
    if (!confirm(`${m.date} · ${m.kind} ${m.qty} pcs · ${m.sku}\n${m.party} · ${m.ref}\nOn hand ${m.before} → ${after} pcs\nSave this permanent entry?`)) return;
    m.id = crypto.randomUUID();
    for (const field of form.elements) field.disabled = true;
    $('reloadStock').disabled = true;
    try { await Workspace.postStock(m); }
    catch {
      alertBox.textContent = 'Save unconfirmed. Refresh and check history before retrying.';
      panel.querySelector('#reloadStock').disabled = false;
      return;
    }
    if (panel.isConnected) await showNansha();
  };
}
if (typeof module !== 'undefined') module.exports = { stockTotals, checkMovement };


function openingLedger(input,date) {
  const moves=[], seen=new Set();
  for(const line of input.trim().split(/\r?\n/)) {
    const [sku,party,item,inQty,outQty,balance,receipt,...legs]=line.split('\t').map(x=>x.trim());
    const fail=()=>{throw Error('Check opening data for '+sku);};
    if(!/^[A-Z0-9][A-Z0-9._-]{0,79}$/.test(sku)||seen.has(sku)||!party||party.length>120||!item||!receipt||legs.length%4) fail();
    seen.add(sku);
    const add=(kind,party,qty,before,ref)=>{
      if(!Number.isSafeInteger(qty)||qty<=0||qty>before && kind==='OUT'||ref.length>120) fail();
      moves.push({date,sku,kind,party,qty,before,ref});
    };
    add('IN',party,+inQty,0,'Snapshot '+receipt+' | '+item);
    let left=+inQty;
    while(legs.length){
      const [dest,mode,mark,qty]=legs.splice(0,4);
      if(!['Sri Lanka','UAE'].includes(dest)||!mode||!mark) fail();
      add('OUT',dest,+qty,left,'Snapshot '+receipt.split(' ')[0]+' | '+mode+' | '+mark);
      left-=+qty;
    }
    if(!balance||!outQty||left!==+balance||+inQty-left!==+outQty) fail();
  }
  return moves;
}
