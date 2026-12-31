(() => {
  const today = () => new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Colombo'}).format(new Date());
  function cents(value) {
    if (!/^\d{1,11}(\.\d{1,2})?$/.test(value)) throw Error('Enter an amount with up to two decimals.');
    const [whole, fraction=''] = value.split('.');
    return Number(whole)*100 + Number(fraction.padEnd(2,'0'));
  }
  const money = n => (n/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  const invoices = r => JSON.parse(r.payment_plan || '[]');
  const linked=r=>invoices(r)[0]?.mergedInto;
  const merged=r=>linked(r)||invoices(r).some(i=>i.members?.length);
  const labelFor=(r,i)=>i.members?.map(m=>m.po).join(' + ')||r.po||i.number;
  function canJoin(anchor,r) {
    const list=invoices(r);
    const source=list[0]||r;
    return anchor.r.id!==r.id && !merged(r) && list.length<=1 && source.currency===anchor.i.currency &&
      source.supplier?.trim() && source.supplier.trim().toLowerCase()===anchor.i.supplier.trim().toLowerCase();
  }
  function mergedPlan(anchor,others,total) {
    const {r,i}=anchor;
    const list=invoices(r);
    if(!others.length || merged(r)||list.length!==1||list[0].id!==i.id||
      new Set([r,...others].map(p=>p.id)).size!==others.length+1 || others.some(p=>!canJoin(anchor,p)))
      throw Error('Select distinct, unmerged orders with one supplier and currency.');
    if(!Number.isSafeInteger(total)||total<=0) throw Error('Enter the confirmed shared invoice total.');
    const target=list[0];
    const member=p=>({id:p.id,po:p.po,product:invoices(p)[0]?.product||p.name,number:invoices(p)[0]?.number||p.po});
    target.members=[r,...others].map(member);
    target.originalTotal=target.total;
    target.total=total;
    const edit=(p,data)=>{
      const command={action:'edit',po_id:p.id,expected_revision:p.revision,fields:{payment_plan:JSON.stringify(data)}};
      if(JSON.stringify(command).length>50000) throw Error('Payment history limit reached for '+p.po);
      return command;
    };
    const links=others.map(p=>{
      const previous=invoices(p)[0];
      if(previous) {
        for(const receipt of previous.receipts) {
          if(target.receipts.some(x=>x.ref===receipt.ref)) throw Error('Overlapping payment references. Reconcile the payment history first.');
          target.receipts.push({...receipt,sourcePo:p.po});
        }
      }
      return edit(p,[{mergedInto:r.id,po:r.po,previous:previous||null}]);
    });
    const result=calculate(r,target);
    return {edits:[edit(r,list),...links],paid:result.paid,balance:result.balance};
  }
  function invoiceFiles(records,r,i) {
    const files=[];
    const include=(owner,invoice)=>{
      if(!invoice) return;
      for(const file of owner.attachments||[]) {
        if(file.category==='invoice' && file.status==='ready' && invoice.documentIds?.includes(file.id))
          files.push({owner,file});
      }
    };
    include(r,i);
    for(const member of i.members||[]) {
      if(member.id===r.id) continue;
      const other=resolveOrder(records,member.po,member.id);
      if(other && linked(other)===r.id) include(other,invoices(other)[0].previous);
    }
    return files;
  }
  function resolveOrder(records,number,id) {
    if(!number || !id) return null;
    const matches=records.filter(r=>r.po===number);
    return matches.length===1 && matches[0].id===id && (!matches[0].po_number||matches[0].po_number===number)
      ? matches[0] : null;
  }
  function stage(r) {
    const next = r.workflow.steps.find(s=>!r.done[s.id]);
    const marked = key => r.done[r.template+'-dispatch-'+key];
    return {packed:!!marked('packed'), final:r.completed || next?.id.includes('-dispatch-') ||
      Object.keys(r.done).some(k=>k.includes('-dispatch-') && r.done[k]),
      label:next ? next.number+' · '+next.label : 'All steps checked'};
  }
  function calculate(r,i,date=today()) {
    const s=stage(r);
    const paid=i.receipts.reduce((a,x)=>a+x.amount,0);
    const balance=i.total-paid;
    const schedule=[...i.parts].sort((a,b)=>a.date.localeCompare(b.date));
    const rest=i.total-schedule.reduce((a,x)=>a+x.amount,0);
    if(rest<0 || balance<0 || !Number.isSafeInteger(balance)) throw Error('Check invoice total, instalments and payments.');
    const finish=i.finished || (i.link && s.packed ? 'Confirmed by PO' : '');
    const finalDate=i.credit || (finish ? (i.finished || '0000') : '');
    if(rest) schedule.push({kind:'Balance',amount:rest,date:finalDate});
    schedule.sort((a,b)=>(a.date||"9999").localeCompare(b.date||"9999"));
    let available=paid,due=0,overdue=0;
    const pending=[];
    for(const part of schedule) {
      const left=Math.max(0,part.amount-available);
      available=Math.max(0,available-part.amount);
      if(!left) continue;
      pending.push({...part,left});
      if(part.date && part.date<=date) due+=left;
      if(part.date && part.date!=='0000' && part.date<date) overdue+=left;
    }
    const alert=balance>0 && (due>0 || s.final || finish || (i.expected && i.expected<=date));
    return {r,i,paid,balance,due,overdue,pending,finish,alert:!!alert};
  }
  function byCurrency(rows) {
    const map=new Map();
    for(const row of rows) {
      const c=row.i.currency;
      if(!map.has(c)) map.set(c,{due:0,balance:0,paid:0});
      const t=map.get(c);
      for(const k of Object.keys(t)) {
        t[k]+=row[k];
        if(!Number.isSafeInteger(t[k])) throw Error('Total exceeds supported range.');
      }
    }
    return map;
  }
  function totals(rows) {
    return [...byCurrency(rows)].map(([c,t])=>c+' · Due now '+money(t.due)+' · Outstanding '+money(t.balance)+' · Paid '+money(t.paid)).join(' / ');
  }
  function referenceCode(record,invoice) {
    if(invoice.members) return invoice.members.map(m=>m.product).join(' + ');
    const saved=invoice.paymentCode?.trim();
    if(saved) return saved;
    const product=invoice.product?.trim()||'';
    const items=record.series_items||[];
    if(items.length) {
      const codes=[...new Set(items.filter(item=>[item.sku,item.model].some(v=>v?.trim().toLowerCase()===product.toLowerCase()))
        .map(item=>item.sku?.trim()).filter(Boolean))];
      return codes.length===1?codes[0]:record.name?.trim()||'';
    }
    return record.sku?.trim() || (/^[\p{L}\d._+/-]+$/u.test(product)&&/\d/.test(product)?product:'');
  }
  function paymentReference(record,code,date) {
    if(!code?.trim()) throw Error('Enter the product code or series.');
    if(!/^\d{4}-\d\d-\d\d$/.test(date)||isNaN(Date.parse(date))||!new Date(date).toISOString().startsWith(date+'T')||date>today())
      throw Error('Select a valid payment date up to today.');
    if(!record.po?.trim()) throw Error('A PO number is required.');
    const used=new Set(invoices(record).flatMap(item=>item.receipts.map(p=>p.ref)));
    const prefix=code.trim()+' / '+date+' / '+record.po+' / ';
    let n=1;
    while(used.has(prefix+String(n).padStart(2,'0'))) n++;
    return prefix+String(n).padStart(2,'0');
  }
  function combinedPayment(lines,date,id) {
    if(lines.length<2) throw Error('Select at least two invoices.');
    const orders=new Map(), seen=new Set(), codes=new Set();
    const {supplier,currency}=lines[0].i;
    let total=0;
    for(const line of lines) {
      const {r,i,amount}=line;
      if(!supplier.trim() || supplier.trim().toLowerCase()!==i.supplier.trim().toLowerCase() || currency!==i.currency)
        throw Error('Select one supplier and one currency.');
      const key=JSON.stringify([r.id,i.id]);
      if(!i.id || seen.has(key)) throw Error('Check the selected invoices for duplicates.');
      seen.add(key);
      if(!orders.has(r.id)) orders.set(r.id,{r,list:invoices(r)});
      const order=orders.get(r.id);
      const target=order.list.find(x=>x.id===i.id);
      if(!target || r.revision!==order.r.revision || target.supplier!==i.supplier || target.currency!==currency)
        throw Error('Invoice changed. Sync before recording this payment.');
      if(!Number.isSafeInteger(amount)||amount<=0||amount>calculate(r,target).balance)
        throw Error('Enter an amount within the outstanding balance for '+i.product+'.');
      total+=amount;
      if(!Number.isSafeInteger(total)) throw Error('Payment exceeds supported range.');
      const code=referenceCode(r,target)||line.code?.trim();
      paymentReference(r,code,date);
      codes.add(code);
      if(!referenceCode(r,target)) target.paymentCode=code;
    }
    const ref=[...codes].join(' + ')+' / '+date+' / GROUP-'+id.slice(0,8).toUpperCase();
    for(const {r,i,amount} of lines) {
      const target=orders.get(r.id).list.find(x=>x.id===i.id);
      if(target.receipts.some(p=>p.groupId===id||p.ref===ref)) throw Error('Payment already recorded.');
      target.receipts.push({amount,date,ref,groupId:id,groupTotal:total,groupSize:lines.length});
    }
    const edits=[...orders.values()].map(({r,list})=>{
      const payment_plan=JSON.stringify(list);
      const edit={action:'edit',po_id:r.id,expected_revision:r.revision,fields:{payment_plan}};
      if(payment_plan.length>100000||JSON.stringify(edit).length>50000) throw Error('Payment history limit reached for '+r.po+'.');
      return edit;
    });
    return {edits,total,ref};
  }
  function paymentSplit(total, amounts, receipts) {
    const value=cents(total);
    const planned=amounts.reduce((sum,n)=>sum+(n?cents(n):0),0);
    const paid=receipts.reduce((sum,p)=>sum+p.amount,0);
    if(planned>value) throw Error('Deposit and instalments exceed the invoice total.');
    if(paid>value) throw Error('Recorded payments exceed the invoice total.');
    return [planned,value-planned,value-paid];
  }
  function orderCheck(r) {
    const items=r.series_items||[];
    if(!items.length || !items.every(item=>Number.isSafeInteger(item.quantity)&&item.quantity>0)) return '';
    const pieces=items.reduce((sum,item)=>sum+item.quantity,0);
    const mismatch=r.quantity && pieces!==r.quantity;
    let subtotal='';
    if(items.every(item=>item.unit_price!=null && /^\d{1,11}(\.\d{1,2})?$/.test(String(item.unit_price)))) {
      const value=items.reduce((sum,item)=>sum+item.quantity*cents(String(item.unit_price)),0);
      if(Number.isSafeInteger(value)) subtotal=' · '+r.currency+' '+money(value)+' before extras';
    }
    return (mismatch?'Check quantity · PO '+r.quantity.toLocaleString('en-US')+' pcs · ':'')+'Model lines '+pieces.toLocaleString('en-US')+' pcs'+subtotal;
  }
  function previousNumber(r,i) {
    return r.po && i.number!==r.po ? ' · Original reference '+esc(i.number) : '';
  }
  function invoiceNumber(record, existing) {
    return existing?.number || record.po || '';
  }
  function duplicateInvoice(rows, record, invoice) {
    const key=value=>value.trim().replace(/\s+/g,' ').toLowerCase();
    return rows.some(({r,i})=>{
      if(r.id===record.id && i.id===invoice.id) return false;
      if(key(i.supplier)!==key(invoice.supplier) || key(i.number)!==key(invoice.number)) return false;
      return r.id!==record.id || invoice.number!==record.po || key(i.product)===key(invoice.product);
    });
  }
  if(typeof module!=='undefined') {module.exports={invoiceFiles,resolveOrder,planMatch,mergedPlan,linked,orderCheck,combinedPayment,referenceCode,paymentReference,calculate,cents,totals,byCurrency,paymentSplit,invoiceNumber,duplicateInvoice};return;}
  const desk=document.getElementById('paymentDesk');
  const bar=document.getElementById('paymentBar');
  let records=[],rows=[],active=false,last='',missing=[],editing=false;
  const button=(key,label)=>`<button type="button" class="secondary" data-pay="${key}">${label}</button>`;
  const title=r=>esc(r.po+' · '+r.name);
  function chart(items) {
    return [...byCurrency(items)].map(([currency,t])=>{
      const total=t.balance+t.paid;
      if(!Number.isSafeInteger(total)) throw Error('Total exceeds supported range.');
      const later=t.balance-t.due;
      const pct=n=>total?100*n/total:0;
      const segments=[['Paid',t.paid,'green'],['Due now',t.due,'orange'],['Not yet due',later,'blue']];
      const share=pct(t.paid);
      return `<div class="payChart">
        <div class="payLine"><b>${esc(currency)} &nbsp; ${money(total)} invoiced</b>
        <span>${share>0&&share<1?'&lt;1':t.balance&&share>99?'&gt;99':Math.round(share)}% paid</span></div>
        <div class="payTrack" aria-hidden="true">${segments.map(([,n,color])=>`<i class="${color}" style="width:${pct(n)}%"></i>`).join('')}</div>
        <div class="payFigures">${segments.map(([label,n,color])=>`<div><span><i class="${color}"></i>${label}</span><b>${money(n)}</b></div>`).join('')}
        <div><span>Total outstanding</span><b>${money(t.balance)}</b></div></div>
      </div>`;
    }).join('') || '<p>No supplier invoices recorded yet.</p>';
  }
  function focusList(alerts,gaps) {
    const priority=x=>x.overdue?0:x.due?1:2;
    const ordered=alerts.slice().sort((a,b)=>priority(a)-priority(b)||
      (a.i.finished||'9999').localeCompare(b.i.finished||'9999'));
    const count=ordered.length+gaps.length;
    const groups=new Map();
    function group(name) {
      const key=(name||'').trim().toLowerCase();
      if(!groups.has(key)) groups.set(key,{name:name||'Supplier missing',items:[],lines:[]});
      return groups.get(key);
    }
    for(const x of ordered){
      const {i}=x;
      const label=x.overdue?'Overdue':x.due?'Due now':'Review';
      const when=x.pending[0]?.date;
      const reason=x.due?i.currency+' '+money(x.due):i.credit?'Credit due '+i.credit:'Check production';
      group(i.supplier).lines.push(`<button type="button" class="payRow" data-pay="invoice:${rows.indexOf(x)}">
        <span class="payTag p${priority(x)}">${label}</span>
        <span>${esc(i.product)}<small>${esc(labelFor(x.r,i))}</small></span>
        <span>${esc(reason)}<small>${x.due&&when&&when!=='0000'?esc(when):'View invoice'} &rsaquo;</small></span></button>`);
    }
    for(const r of gaps) group(r.supplier).lines.push(`<button type="button" class="payRow" data-pay="new:${records.indexOf(r)}"><span class="payTag p2">Missing</span><span>${title(r)}</span><span>Add invoice &rsaquo;</span></button>`);
    for(const x of rows) if(x.balance) group(x.i.supplier).items.push(x);
    const entries=[...groups.values()].map(({name,items,lines})=>`
      <div class="paySupplier">
        <div class="paySupplierHead"><strong>${esc(name)}</strong>
        ${[...byCurrency(items)].map(([code,t])=>`<div class="paySupplierTotals">
          <span>Due now<b>${esc(code)} ${money(t.due)}</b></span>
          <span>Outstanding<b>${esc(code)} ${money(t.balance)}</b></span>
        </div>`).join('')}</div>
        ${lines.join('')}
      </div>`);
    const amounts=[...byCurrency(rows)].map(([code,t])=>
      `<span class="paymentFigures"><b>${esc(code)}</b> <strong>Due now <b>${money(t.due)}</b></strong> <strong>Outstanding <b>${money(t.balance)}</b></strong></span>`).join('');
    return `<svg class="walletArt" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M3 7V6a2 2 0 0 1 2-2l12-2v5M5 7h14a2 2 0 0 1 2 2v3m0 5v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6q0 1 2 1Z"/><path d="M22 12h-5a2.5 2.5 0 0 0 0 5h5Z"/><circle cx="17.5" cy="14.5" r=".55" fill="currentColor"/></svg><details class="payStrip"><summary>
      <b class="paymentTitle">Payment Plan</b>
      ${Workspace.connected?'':'<em>Offline · Partial data</em>'}
      ${amounts||'<span>No invoices</span>'}
      ${count?'<b class="payCount">'+count+' reminder'+(count===1?'':'s')+'</b>':''}
      ${alerts.some(x=>x.overdue)?'<em>Overdue</em>':''}
      ${missing.length?'<span>'+missing.length+' PO'+(missing.length===1?'':'s')+' without invoices</span>':''}
      </summary>${chart(rows)}${entries.join('')}</details>
      <button type="button" class="primary" data-pay="open" aria-label="Open Payment Plan"><span class="planFull">Payment plan</span><span class="planShort">Open</span> &rarr;</button>`;
  }
  function refresh(data) {
    records=data;
    active=true;
    try {
      rows=data.filter(r=>!linked(r)).flatMap(r=>invoices(r).map(i=>{
        const row=calculate(r,i);
        if(row.balance && i.members?.some(m=>data.some(p=>p.id===m.id && stage(p).final))) row.alert=true;
        return row;
      }));
      missing=data.filter(r=>!invoices(r).length);
      const alerts=rows.filter(x=>x.alert);
      const gaps=missing.filter(r=>stage(r).final);
      const names=[...alerts.map(x=>labelFor(x.r,x.i)+' · '+x.i.product),...gaps.map(r=>r.po+' needs invoice')];
      const expanded=bar.querySelector?.('.payStrip')?.open;
      bar.innerHTML=focusList(alerts,gaps);
      if(expanded) bar.querySelector('.payStrip').open=true;
      if(desk.open && !editing) overview();
      const key=today()+JSON.stringify(names);
      if(names.length && key!==last && localStorage.getItem('supplierAlerts')==='on' && window.Notification?.permission==='granted'){
        last=key;
        const options={body:names.join(' / '),tag:'supplier-payments'};
        if(navigator.serviceWorker?.controller) navigator.serviceWorker.ready.then(reg=>reg.showNotification('Review supplier payments',options)).catch(()=>{});
        else try {new Notification('Review supplier payments',options);} catch {}
      }
    } catch(e) {
      bar.textContent='Payment summary unavailable. '+e.message;
      if(desk.open) desk.close();
    }
  }
  function timeline(r) {
    return `<small>Production date ${esc(r.productionDate||'—')} · PO deadline ${esc(r.deadline||'—')} · ${esc(stage(r).label)}</small>`;
  }
  function combinedHistory(group) {
    const payments=new Map();
    for(const {r,i} of group) for(const p of i.receipts) {
      if(!p.groupId) continue;
      if(!payments.has(p.groupId)) payments.set(p.groupId,{p,currency:i.currency,items:[]});
      payments.get(p.groupId).items.push({r,i,product:i.product,amount:p.amount});
    }
    if(!payments.size) return '';
    return `<details><summary>Combined payment history (${payments.size})</summary>
      ${[...payments.values()].sort((a,b)=>b.p.date.localeCompare(a.p.date)).map(({p,currency,items})=>`
        <article><strong>${esc(p.date)} · ${esc(currency)} ${money(p.groupTotal)}</strong>
        <p>${esc(p.ref)}</p>
        ${items.map(x=>ledgerRow(p.date,poBadges(x.r,x.i)+' '+esc(x.product),currency,x.amount)).join('')}
        ${items.length===p.groupSize?'':'<p>Some invoices are outside this view.</p>'}</article>`).join('')}</details>`;
  }
  function mergeEditor(anchor) {
    editing=true;
    const {r,i}=anchor;
    const choices=records.filter(p=>canJoin(anchor,p));
    desk.innerHTML=`<div class="invoiceEditor"><div class="invoiceHead"><div>${button('open','← Payment plan')}<h2>Merge into one invoice</h2></div>
      <div class="invoiceId">${esc(i.supplier)}<output>${esc(i.currency)}</output></div></div>
      <form><section><h3>Keep this invoice and its payment schedule</h3>
      <p>${poTitle(r)} · ${money(i.total)} invoiced · ${money(anchor.paid)} paid</p>
      <h3>Include these orders</h3>
      ${choices.map((p,j)=>`<label class="packingLink"><input type="checkbox" name="join" value="${j}"><span>${poTitle(p)}<br>${invoices(p).length?'Recorded total '+money(invoices(p)[0].total):'No separate invoice'}</span></label>`).join('')}
      </section><section>${amount('shared','Shared invoice total ('+i.currency+')',i.total)}
      <p>Enter the total covering all selected POs once. Existing payments carry over. Only the first invoice’s schedule stays active. This replaces separate balances and cannot be undone here.</p>
      <div class="invoicePreview" aria-live="polite"></div></section>
      <div class="invoiceActions"><p role="alert"></p><button type="submit" class="primary" disabled>Merge invoice</button></div></form></div>`;
    desk.scrollTop=0;
    const form=desk.querySelector('form'),submit=form.querySelector('[type=submit]'),preview=form.querySelector('.invoicePreview');
    function review(){
      submit.disabled=true;
      const data=new FormData(form);
      const selected=data.getAll('join').map(n=>choices[Number(n)]);
      if(!selected.length){preview.textContent='Select at least one additional PO.';return;}
      try {
        const total=cents(data.get('shared'));
        const plan=mergedPlan(anchor,selected,total);
        const summary=[r,...selected].map(p=>p.po).join(' + ')+' · '+i.currency+' '+money(total)+' total · '+money(plan.paid)+' paid · '+money(plan.balance)+' outstanding';
        preview.textContent=summary;
        submit.disabled=false;
        return {plan,summary};
      }catch(error){preview.textContent=error.message;}
    }
    form.oninput=form.onchange=()=>{form.dataset.changed='yes';review();};
    review();
    form.onsubmit=async event=>{
      event.preventDefault();
      const result=review();
      if(!result||!confirm('Merge under '+i.supplier+'? '+result.summary+' · No new payment will be recorded.'))return;
      submit.disabled=true;
      let failure;
      const ok=await Workspace.run(()=>Workspace.recordGroup(result.plan.edits),message=>{failure=message;});
      if(ok){overview();desk.scrollTop=0;}
      else {form.querySelector('[role=alert]').textContent=(failure||'Workspace busy.')+' Sync before retrying.';submit.disabled=false;}
    };
  }
  function groupButtons(group) {
    const currencies=[...new Set(group.map(x=>x.i.currency))];
    return currencies.map(currency=>{
      const open=group.filter(x=>x.balance && x.i.currency===currency);
      return open.length>1?button('combine:'+rows.indexOf(open[0]),'Combine invoices · '+esc(currency)+' ('+open.length+')'):'';
    }).join(' ');
  }
  function combine(anchor) {
    editing=true;
    const {supplier,currency}=anchor.i;
    const choices=rows.filter(x=>x.balance && x.i.currency===currency &&
      x.i.supplier.trim().toLowerCase()===supplier.trim().toLowerCase())
      .sort((a,b)=>(a.i.finished||'9999').localeCompare(b.i.finished||'9999'));
    const id=crypto.randomUUID();
    desk.innerHTML=`<div class="invoiceEditor"><div class="invoiceHead"><div>
      ${button('open','← Payment plan')}<h2>Combine invoices</h2></div>
      <div class="invoiceId">${esc(supplier)}<output>${esc(currency)}</output></div></div>
      <form><section><h3><span>01</span> Select invoices</h3>
      <p>Amounts start at the full outstanding balance. Reduce any amount for a partial payment.</p>
      ${choices.map(({r,i,balance,due},j)=>`<article class="combineLine">
        <label class="packingLink"><input type="checkbox" name="pick" value="${j}">
        <span><strong>${poBadges(r,i)} ${esc(i.product)}</strong><br>
        <small>Finished ${esc(i.finished||'unconfirmed')}</small><br>
        Outstanding ${money(balance)} · Due now ${money(due)}</span></label>
        <fieldset disabled hidden><div class="payGrid">${amount('sum'+j,'Apply to this invoice',balance,'required max="'+(balance/100).toFixed(2)+'"')}
        ${referenceCode(r,i)?'':field('code'+j,'Product code or series')}</div></fieldset></article>`).join('')}
      </section><section><h3><span>02</span> Review payment</h3>
      <div class="payGrid">${field('date','Payment date',today(),'date','required max="'+today()+'"')}</div>
      <div class="invoicePreview" aria-live="polite"></div>
      <small>Records one payment across the selected invoices. No funds are transferred.</small></section>
      <div class="invoiceActions"><p role="alert"></p><button class="primary" type="submit" disabled>Record combined payment</button></div></form></div>`;
    desk.scrollTop=0;
    const form=desk.querySelector('form'),submit=form.querySelector('[type=submit]');
    const preview=form.querySelector('.invoicePreview'),status=form.querySelector('[role=alert]');
    function review() {
      submit.disabled=true;
      status.textContent='';
      const selected=[];
      for(const box of form.querySelectorAll('[name=pick]')) {
        const fields=box.closest('article').querySelector('fieldset');
        fields.disabled=fields.hidden=!box.checked;
        if(box.checked) selected.push(Number(box.value));
      }
      let total=0;
      try {
        const lines=selected.map(j=>{
          const n=cents(form.elements['sum'+j].value);
          total+=n;
          return {...choices[j],amount:n,code:form.elements['code'+j]?.value};
        });
        preview.textContent=selected.length+' selected · '+currency+' '+money(total);
        if(lines.length<2) return;
        const date=form.elements.date.value;
        const plan=combinedPayment(lines,date,id);
        preview.innerHTML=`<div>${lines.length} invoices · Combined payment<b>${esc(currency)} ${money(plan.total)}</b></div><div>Payment reference<b>${esc(plan.ref)}</b></div>`;
        submit.disabled=false;
        return {plan,lines,date};
      } catch(error) {
        preview.textContent=selected.length+' selected · Check payment details';
        status.textContent=error.message;
      }
    }
    form.oninput=form.onchange=review;
    review();
    form.onsubmit=async event=>{
      event.preventDefault();
      const result=review();
      if(!result) return;
      const {plan,lines,date}=result;
      const detail=lines.map(x=>labelFor(x.r,x.i)+' · '+x.i.product+' · '+money(x.amount)+' → remaining '+money(x.balance-x.amount)).join('\n');
      if(!confirm('Record '+currency+' '+money(plan.total)+' paid to '+supplier+' on '+date+'?\n'+plan.ref+'\n'+detail)) return;
      submit.disabled=true;
      let failure;
      const saved=await Workspace.run(()=>Workspace.recordGroup(plan.edits),message=>{failure=message;});
      if(!desk.contains(form)) return;
      if(saved) {overview();desk.scrollTop=0;}
      else {
        status.textContent=(failure||'Workspace busy.')+' Sync and check payment history before retrying.';
        submit.disabled=false;
      }
    };
  }
  function planFigures(items) {
    return [...byCurrency(items)].map(([currency,t])=>{
      const total=t.paid+t.balance;
      if(!Number.isSafeInteger(total)) throw Error('Total exceeds supported range.');
      const percent=total?100*t.paid/total:0;
      return `<section class="planFigures">
        <div class="planCaption"><strong>${esc(currency)} · All invoices</strong><span>${money(total)} invoiced</span></div>
        <div class="planMeter" aria-hidden="true"><i style="width:${percent}%"></i></div>
        <div class="planNumbers"><div>Due now<b>${money(t.due)}</b></div><div>Outstanding<b>${money(t.balance)}</b></div><div>Paid<b>${money(t.paid)}</b></div></div>
      </section>`;
    }).join('');
  }
  const planStatus=x=>!x.balance?'Settled':x.overdue?'Overdue':x.due?'Due now':x.alert?'Review':'Scheduled';
  const planRank=x=>!x.balance?4:x.overdue?0:x.due?1:x.alert?2:3;
  function poBadge(order) {
    return `<button type="button" class="poBadge" data-pay="inspect" data-order-id="${esc(order.id)}" data-number="${esc(order.po)}" aria-label="View purchase order ${esc(order.po)}" aria-haspopup="dialog"><span>PO</span>${esc(order.po)}</button>`;
  }
  function poBadges(r,i) {
    return (i.members||[r]).map(poBadge).join(' ');
  }
  function poTitle(r) {return poBadge(r)+' · '+esc(r.name);}
  function inspectOrder(trigger) {
    const {number,orderId}=trigger.dataset;
    const record=resolveOrder(records,number,orderId);
    const dialog=document.getElementById('paymentOrder');
    const back='<button type="button" class="secondary" autofocus data-return-plan>← Back to payment plan</button>';
    dialog.innerHTML=`<form method="dialog">${back}</form><h2 id="paymentOrderTitle">${esc(number)}</h2><p role="alert">Could not verify this PO. Sync the workspace and try again.</p>`;
    if(record) {
      const {flow,next,done}=progress(record);
      const costs=productCostFields(record);
      const fields=entries=>`<dl>${entries.map(([label,value])=>`<div><dt>${esc(label)}</dt><dd>${esc(value??'')||'—'}</dd></div>`).join('')}</dl>`;
      const additional=Object.entries(record).filter(([k,v])=>/^(spec_|packaging_)/.test(k)&&v!=null&&v!==''&&
        !(record.template==='cable'&&record.series_items?.length&&cableKeys.includes(k))&&!costs.some(([key])=>key===k));
      const specs=additional.map(([k,v])=>[k.replace(/^spec_/,'').replaceAll('_',' '),typeof v==='object'?JSON.stringify(v):v]);
      const bills=rows.filter(x=>x.i.members?x.i.members.some(m=>m.id===orderId&&m.po===number):x.r.id===orderId);
      const docs=(record.attachments||[]).filter(f=>!f.status||f.status==='ready').map(file=>({owner:record,file}));
      for(const bill of bills) for(const entry of invoiceFiles(records,bill.r,bill.i)) {
        if(!docs.some(d=>d.file.id===entry.file.id)) docs.push(entry);
      }
      dialog.innerHTML=`<div class="invoiceHead"><div><form method="dialog">${back}</form>
        <h2 id="paymentOrderTitle">${esc(number)} · ${esc(record.name)}</h2></div>
        <div class="invoiceId">${Workspace.connected?'Purchase order':'Offline copy'}<output>${record.completed?'Completed':'In progress'}</output></div></div>
        <section><h3>Order details</h3>${fields([
          ['PO supplier',record.supplier],['Brand',record.brand],['Workflow',flow.title||record.template],
          ['Order quantity',record.quantity],['Unit price',record.unitPrice==null?'':record.currency+' '+record.unitPrice],
          ['MOQ',record.moq],['Manufactured in',record.manufacturingCountry],['Destination',record.destination],
          ['Production date',record.productionDate],['Deadline',record.deadline],['Previously produced',record.previouslyProduced],
          ['Blocker',record.blocker]
        ])}
        ${record.series_items?.length?`<p>${esc(orderCheck(record))}</p>`:''}</section>
        ${seriesSummary(record).replace('id="seriesSummary"','')}
        <section><h3>Payment plan</h3>${bills.map(({i,paid,balance,due})=>`
          <p><b>${i.members?'Shared invoice · Amounts cover all listed POs':'Invoice'}</b><br>${esc(labelFor(record,i))} · ${esc(i.supplier)}</p>
          ${fields([['Total',i.currency+' '+money(i.total)],['Paid',i.currency+' '+money(paid)],['Outstanding',i.currency+' '+money(balance)],['Due now',i.currency+' '+money(due)],['Expected finish',i.expected],['Confirmed finish',i.finished],['Credit due',i.credit]])}`).join('')||'No verified invoice available.'}</section>
        <section><h3>Workflow · ${done} of ${flow.steps.length} checked</h3>
        <p>${next?'Next unchecked step · '+esc(next.number+' · '+next.label):'All steps checked'}</p>
        <details><summary>Full workflow</summary>${flow.steps.map(step=>`<p><b>${record.done[step.id]?'✓ Done':'Pending'}</b> · ${esc(step.number+' · '+step.label)}</p>`).join('')}</details></section>
        <section><details><summary>Specifications, packaging & costs</summary>
        ${fields([...specs,['Packaging details',record.packagingDetails],...costs.map(([key,label])=>[label,record[key]])])}
        ${fullCostSummary(record,record)}</details></section>
        <section><h3>Documents · ${docs.length}</h3>${docs.map(({owner,file:f})=>`<p>${esc(f.original_name)} ${viewDocumentButton(owner,f)}</p>`).join('')||'No attachments'}</section>`;
    }
    dialog.querySelector('[data-return-plan]').onclick=()=>dialog.close();
    dialog.showModal();
    dialog.scrollTop=0;
  }
  function ledgerDate(value) {
    if(!value||value==='0000') return value==='0000'?'On packing':'On completion';
    if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||isNaN(Date.parse(value))) return esc(value);
    return `<time datetime="${value}">${new Intl.DateTimeFormat('en-GB',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(value))}</time>`;
  }
  function ledgerRow(date,description,currency,amount) {
    return `<div class="ledgerRow"><span>${ledgerDate(date)}</span><div>${description}</div><strong><span>${esc(currency)}</span> ${money(amount)}</strong></div>`;
  }
  function ledger(x) {
    const {i,r}=x;
    const ids=new Map((i.members||[r]).map(order=>[order.po,order]));
    const reference=ref=>String(ref||'—').split(' / ').map(v=>ids.has(v)?poBadge(ids.get(v)):esc(v)).join(' / ');
    return `<div class="billLedger">
      ${i.number && i.number!==r.po?`<small>Original invoice reference <code>${esc(i.number)}</code></small>`:''}
      ${x.pending.length?`<div class="ledgerTitle">Remaining payments</div>${x.pending.map(p=>ledgerRow(p.date,esc(p.kind),i.currency,p.left)).join('')}`:''}
      <div class="ledgerTitle">Original schedule</div>
      ${i.parts.map(p=>ledgerRow(p.date,esc(p.kind),i.currency,p.amount)).join('')}
      ${i.total>i.parts.reduce((sum,p)=>sum+p.amount,0)?ledgerRow(i.credit||i.finished||(x.finish?'0000':''),'Final balance',i.currency,i.total-i.parts.reduce((sum,p)=>sum+p.amount,0)):''}
      <div class="ledgerTitle">Payment history · ${i.receipts.length}</div>
      ${i.receipts.length?`<div class="ledgerRow ledgerHead"><span>Date</span><span>Payment reference</span><span>Amount paid</span></div>`:'No payments recorded'}
      ${i.receipts.map(p=>ledgerRow(p.date,reference(p.ref)+(p.groupId?`<small>Invoice share of ${esc(i.currency)} ${money(p.groupTotal)} across ${p.groupSize} invoices</small>`:''),i.currency,p.amount)).join('')}
    </div>`;
  }
  function supplierFiles(row) {
    editing=true;
    const {r,i}=row;
    const identity=labelFor(r,i);
    const current=()=>rows.find(x=>x.r.id===r.id && x.i.id===i.id && x.r.po===r.po &&
      labelFor(x.r,x.i)===identity && x.i.supplier===i.supplier && x.i.product===i.product);
    desk.innerHTML=`<div class="invoiceEditor"><div class="invoiceHead"><div>
      ${button('open','← Payment plan')}<h2>Supplier invoice</h2></div>
      <div class="invoiceId">Invoice / PO<div>${poBadges(r,i)}</div></div></div>
      <section><h3>${esc(i.supplier)}</h3>
      <p>${esc(i.members?.map(m=>m.product).join(' + ')||i.product)} · ${esc(i.currency)} ${money(i.total)}</p>
      ${i.members?'<p>One upload covers all POs shown above.</p>':''}
      <label>Choose supplier invoice<input type="file" aria-label="Choose supplier invoice"></label>
      <p>Up to 10 MiB per file. Stored in your private Google Drive.</p>
      <button type="button" class="primary" data-upload disabled>Upload invoice</button>
      <button type="button" class="secondary" data-drive hidden>Connect Drive & retry</button>
      <p role="status" aria-live="polite"></p></section>
      <section><h3>Attached documents</h3><div data-files></div></section></div>`;
    desk.scrollTop=0;
    const input=desk.querySelector('input[type=file]'),upload=desk.querySelector('[data-upload]');
    const status=desk.querySelector('[role=status]'),drive=desk.querySelector('[data-drive]');
    const queued=()=>Workspace.queued(r.id).filter(item=>item.command.invoice_id===i.id);
    function display(message='') {
      const x=current();
      if(!x){upload.disabled=true;status.textContent='Invoice changed. Return to the payment plan and reopen it.';return;}
      const files=invoiceFiles(records,x.r,x.i);
      desk.querySelector('[data-files]').innerHTML=files.map(({owner,file})=>
        `<p>${esc(file.original_name)} · ${Math.ceil(file.byte_size/1024)} KB ${viewDocumentButton(owner,file)}</p>`).join('')||'<p>No documents linked to this invoice yet.</p>';
      const pending=queued();
      drive.hidden=!pending.length||!Workspace.connected;
      upload.disabled=!input.files.length||!!pending.length||!Workspace.connected;
      status.textContent=message || (pending.length?
        'Pending sync · '+pending.map(p=>p.command.name).join(', ')+'. '+(Workspace.documentSyncMessage||'Keep this tab open until synced.'):
        Workspace.connected?'':'Connect to the internet to upload or view documents.');
    }
    display();
    input.onchange=()=>display();
    async function save(retry) {
      const file=input.files[0];
      if(!retry) {
        if(!file || !current() || queued().length) return display();
        if(!file.size || file.size>10485760 || file.name.length>255) return display('Choose a non-empty file up to 10 MiB with a name under 256 characters.');
        if(Workspace.queuedDocumentBytes+file.size>41943040) return display('Sync queued documents first.');
        if(invoiceFiles(records,current().r,current().i).some(x=>x.file.original_name===file.name && x.file.byte_size===file.size))
          return display('A file with this name and size is already linked. Check the saved copy or rename the new version.');
      }
      const id=retry?queued()[0]?.id:crypto.randomUUID();
      if(!id) return display();
      upload.disabled=drive.disabled=true;
      status.textContent='Waiting for private Drive storage…';
      let failure;
      const ok=await Workspace.run(async()=>{
        if(retry) return Workspace.retryDocumentDrive();
        const item={kind:'document',id,finishId:crypto.randomUUID(),
          command:{action:'reserve_attachment',po_id:r.id,invoice_id:i.id,category:'invoice',name:file.name,size:file.size},
          bytes:await WenuraVault.encodeFile(file),type:file.type||'application/octet-stream'};
        await Workspace.enqueue([item],()=>{input.value='';});
      },message=>{failure=message;});
      if(!desk.contains(input)) return;
      drive.disabled=false;
      const x=current();
      const verified=x && invoiceFiles(records,x.r,x.i).some(entry=>entry.file.id===id);
      display(verified?'Saved and linked to '+identity+'.':failure||(!ok?'Workspace busy. Retry shortly.':queued().length?'':'Sync and verify the attachment before retrying.'));
    }
    upload.onclick=()=>save(false);
    drive.onclick=()=>save(true);
  }
  function invoiceLine(x) {
    const {i,r}=x,idx=rows.indexOf(x);
    const status=planStatus(x);
    const search=[r.po,i.number,i.product,...(i.members||[]).flatMap(m=>[m.po,m.product])].join(' ');
    return `<details class="planBill" id="payInvoice${idx}" data-find="${esc(search)}" data-state="${x.due?'due':x.balance?'open':'paid'}">
      <summary><span><b>${esc(i.product)}${i.members?' · '+i.members.length+' POs':''}</b><small>${poBadges(r,i)}</small></span>
        <span class="planTag tone${planRank(x)}">${status}</span>
        <span class="billAmount">${esc(i.currency)} ${money(x.due||x.balance||x.paid)}<small>${x.due?'Due now':x.balance?'Outstanding':'Paid'}</small></span></summary>
      <div class="billBody">
        ${i.members?`<b>One shared invoice</b>${i.members.map(m=>`<p>${poBadge(m)} ${esc(m.product)}</p>`).join('')}`:''}
        <div class="planNumbers"><div>Invoiced<b>${money(i.total)}</b></div><div>Paid<b>${money(x.paid)}</b></div><div>Outstanding<b>${money(x.balance)}</b></div></div>
        ${x.overdue?`<p>Overdue · ${esc(i.currency)} ${money(x.overdue)}</p>`:''}
        <div class="billActions">${button('supplierFiles:'+idx,'Supplier invoice · '+(invoiceFiles(records,r,i).length||'Upload'))}${x.balance?button('post:'+idx,'Record payment'):''}${button('edit:'+idx,'Edit invoice')}${!merged(r)&&invoices(r).length===1&&records.some(p=>canJoin(x,p))?button('merge:'+idx,'Merge invoice'):''}</div>
        <details><summary>Payment schedule & history</summary>${ledger(x)}</details>
        <details><summary>Production timeline</summary><p>Expected ${esc(i.expected||'—')} · Finished ${esc(x.finish||'Unconfirmed')}</p>${timeline(r)}</details>
      </div></details>`;
  }
  function planMatch(supplier,parts,state,mode,q) {
    return (mode==='all'||state===mode||(mode==='open'&&state==='due')) &&
      (supplier+' '+parts).toLowerCase().includes(q.trim().toLowerCase());
  }
  function overview() {
    editing=false;
    const groups=new Map();
    function supplier(name) {
      const key=(name||'').trim().toLowerCase();
      if(!groups.has(key)) groups.set(key,{name:name||'Supplier missing',items:[],pending:[]});
      return groups.get(key);
    }
    rows.forEach(x=>supplier(x.i.supplier).items.push(x));
    missing.forEach(r=>supplier(r.supplier).pending.push(r));
    const priority=g=>Math.min(g.pending.length?2:5,...g.items.map(planRank));
    const ordered=[...groups.values()].sort((a,b)=>priority(a)-priority(b)||a.name.localeCompare(b.name));
    const alerts=localStorage.getItem('supplierAlerts')==='on';
    const lastSearch=desk.querySelector?.('#planSearch')?.value||'';
    const lastFilter=desk.querySelector?.('#planFilter')?.value||'all';
    desk.innerHTML=`<div class="planView">
      <div class="planTop"><div><small>${today()} · Sri Lanka</small><h2>Purchasing payment plan</h2></div>${button('close','Close')}</div>
      <div class="planContent">
      ${Workspace.connected?'':'<p role="alert">Offline · Partial records only. Sync before paying.</p>'}
      ${planFigures(rows)}
      <small>Outstanding includes amounts due now. ${missing.length?missing.length+' PO'+(missing.length===1?'':'s')+' without invoices excluded.':''}</small>
      <div class="planTools"><input id="planSearch" type="search" aria-label="Search suppliers, POs or products" placeholder="Search supplier, PO or product" value="${esc(lastSearch)}">
        <select id="planFilter" aria-label="Filter invoices"><option value="all">All invoices</option><option value="due">Due now</option><option value="open">Outstanding</option><option value="paid">Settled</option><option value="missing">Missing invoices</option></select>
        ${button('add','+ Add invoice')}</div>
      <div class="planCaption"><b>Suppliers · ${groups.size}</b><small>Overdue first</small></div>
      ${ordered.map(({name,items,pending})=>{
        const totals=[...byCurrency(items)];
        const count=items.length;
        return `<details class="planSupplier" data-supplier="${esc(name)}" ${groups.size===1?'open':''}>
          <summary><span><h3>${esc(name)}</h3><small>${count} invoice${count===1?'':'s'}${pending.length?' · '+pending.length+' missing':''}</small></span>
          ${groups.size===1?'':`<span class="billAmount">${totals.map(([c,t])=>esc(c)+' '+money(t.balance)).join('<br>')}<small>${count?'Outstanding':''}</small></span>`}</summary>
          <div class="supplierBody">
          ${groups.size>1?totals.map(([c,t])=>`<small>${esc(c)} · Due now ${money(t.due)} · Paid ${money(t.paid)}</small>`).join('<br>'):''}
          ${groupButtons(items)}${combinedHistory(items)}
          ${items.sort((a,b)=>planRank(a)-planRank(b)||(a.i.finished||'9999').localeCompare(b.i.finished||'9999')).map(invoiceLine).join('')}
          ${pending.map(r=>`<details class="planBill" data-find="${title(r)}" data-state="missing"><summary><span><b>${poTitle(r)}</b></span><span class="planTag tone2">Amount unconfirmed</span></summary>${pendingOrders([r],!!count)}</details>`).join('')}
          </div></details>`;
      }).join('')}
      <p id="planEmpty" ${groups.size?'hidden':''}>${groups.size?'No matching invoices.':'No orders to display.'}</p>
      <div class="planFoot"><small>Totals cover all recorded invoices. Sync before paying.</small>${button('notify',alerts?'Disable desktop alerts':'Enable desktop alerts')}</div>
      </div></div>`;
    const input=desk.querySelector('#planSearch'),select=desk.querySelector('#planFilter');
    if(!input||!select) return;
    select.value=lastFilter;
    function filter() {
      const q=input.value.trim().toLowerCase(),mode=select.value;
      let visible=0;
      for(const group of desk.querySelectorAll('.planSupplier')) {
        let matches=0;
        for(const bill of group.querySelectorAll('.planBill')) {
          const state=bill.dataset.state;
          const hit=planMatch(group.dataset.supplier,bill.dataset.find,state,mode,q);
          bill.hidden=!hit;
          if(hit) matches++;
        }
        group.hidden=!matches;
        group.open=!!matches&&(groups.size===1||!!q||mode!=='all');
        visible+=matches;
      }
      desk.querySelector('#planEmpty').hidden=!!visible;
    }
    input.oninput=select.onchange=filter;
    filter();
  }
  function pendingOrders(orders,matched) {
    return orders.map(r=>`<article style="border:1px dashed #c98536;background:#fffbf2">
      <strong>${poTitle(r)}</strong><p><b>Amount unconfirmed</b> · ${esc(r.supplier)} · Excluded from totals</p>
      <p>${esc(orderCheck(r))}</p><p>${timeline(r)}</p>
      ${matched?'<p>Use Merge invoice above for a shared total, or add a separate invoice for an independent balance.</p>':''}
      ${button('new:'+records.indexOf(r),'Add invoice')}</article>`).join('');
  }
  const field=(name,label,value='',type='text',extra='required')=>
    `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" maxlength="120" ${extra}></label>`;
  const amount=(name,label,n,extra='required')=>field(name,label,n==null?'':(n/100).toFixed(2),'number','min="0.01" step="0.01" '+extra);
  function editor(r,index=-1,post=false,back='open') {
    editing=true;
    if(index<0 && merged(r)) return alert('Already included in a merged invoice.');
    const list=invoices(r);
    const number=invoiceNumber(r,list[index]);
    const i=list[index]||{number,id:crypto.randomUUID(),supplier:r.supplier,product:r.name,currency:r.currency,parts:[],receipts:[],link:!list.length&&!r.series_items?.length};
    const code=post?referenceCode(r,i):'';
    const deposit=i.parts.find(p=>p.kind==='Deposit');
    desk.innerHTML=`<div class="invoiceEditor">
      <div class="invoiceHead">
        <div>${button(back,'← Back')}<h2>${post?'Record payment':index<0?'New invoice':'Edit invoice'}</h2></div>
        <div class="invoiceId">${index<0?'Invoice number · From PO':'Invoice number'}<div>${poBadges(r,i)}</div>${previousNumber(r,i)}</div>
      </div>
      <form>${post?`<section><h3>${esc(i.product)} · ${esc(i.supplier)}</h3>
        <p>${esc(i.currency)} ${money(calculate(r,i).balance)} outstanding. Payments cover the earliest scheduled amounts first.</p>
        <div class="payGrid">${amount('paid','Amount paid')}${field('date','Payment date',today(),'date','required max="'+today()+'"')}
        </div>
        ${code?'':field('paymentCode','Product code or series (saved for this invoice)')}
        <div class="invoicePreview" style="margin:14px 0 0"><div>Payment reference · Automatic
        <b><output id="paymentReference" aria-live="polite"></output></b></div></div></section>`:`
        <section><h3><span>01</span> Invoice details</h3>
          ${orderCheck(r)?`<p><b>${esc(orderCheck(r))}</b><br>Verify the supplier invoice before saving.</p>`:''}
          <div class="payGrid identity">${field('supplier','Supplier',i.supplier,'text','required list="paymentSuppliers"')}<datalist id="paymentSuppliers">${[...new Set(rows.map(x=>x.i.supplier))].map(s=>`<option value="${esc(s)}"></option>`).join('')}</datalist>${field('product','Product / model',i.product)}
          <label>Currency<select name="currency" required ${i.receipts.length?'disabled':''}>
          ${['USD','LKR','AED','CNY'].includes(i.currency)?'':'<option value="">Select</option>'}
          ${['USD','LKR','AED','CNY'].map(c=>`<option ${i.currency===c?'selected':''}>${c}</option>`).join('')}</select></label>
          ${amount('total','Invoice total',i.total)}</div>
        </section>
        <section><h3><span>02</span> Production &amp; credit terms</h3>
          <div class="payGrid dates">${field('expected','Expected finish',i.expected,'date','')}
          ${field('finished','Confirmed finish',i.finished,'date','max="'+today()+'"')}
          ${field('credit','Credit due date (optional)',i.credit,'date','')}</div>
          <label class="packingLink"><input type="checkbox" name="link" ${i.link?'checked':''}> Use packing confirmation as the payment trigger when both confirmed finish and credit due date are blank.</label>
        </section>
        <section><h3><span>03</span> Payment schedule</h3>
          <div class="payGrid">${amount('deposit','Deposit (optional)',deposit?.amount,'')}${field('depositDate','Deposit due',deposit?.date,'date','')}</div>
          <div id="parts"></div>${button('part','+ Add production instalment')}
        </section>
        <div class="invoicePreview" aria-live="polite"></div>`}
        <div class="invoiceActions"><p role="alert"></p><button class="primary" type="submit">Confirm and save →</button></div>
      </form></div>`;
    desk.scrollTop=0;
    const form=desk.querySelector('form');
    function preview() {
      const node=form.querySelector('.invoicePreview');
      const data=new FormData(form);
      const currency=i.receipts.length?i.currency:data.get('currency');
      if(!data.get('total')||!currency) {
        node.textContent='Enter the invoice total and currency to preview the payment split.';
        return;
      }
      try {
        const values=paymentSplit(data.get('total'),[data.get('deposit'),...data.getAll('partial')],i.receipts);
        node.innerHTML=['Deposit + instalments','Final scheduled amount','Outstanding after payments'].map((label,k)=>
          `<div>${label}<b>${esc(currency)} ${money(values[k])}</b></div>`).join('');
      } catch(error) { node.textContent=error.message; }
    }
    function add(p={}) {
      const line=document.createElement('div');
      line.className='payGrid';
      line.innerHTML=amount('partial','Instalment',p.amount)+field('when','Due date',p.date,'date')+button('remove','Remove instalment');
      line.querySelector('button').onclick=()=>{line.remove();preview();};
      form.querySelector('#parts').append(line);
    }
    if(!post) {
      form.querySelector('[data-pay=part]').onclick=()=>{add();preview();};
      i.parts.filter(p=>p.kind!=='Deposit').forEach(add);
      form.oninput=preview;
      preview();
    } else {
      const display=form.querySelector('#paymentReference');
      const updateReference=()=>{
        try {
          display.textContent=paymentReference(r,code||form.elements.paymentCode.value,form.elements.date.value);
        } catch(error) { display.textContent=error.message; }
      };
      form.oninput=form.onchange=updateReference;
      updateReference();
    }
    form.onsubmit=async event=>{
      event.preventDefault();
      const submit=form.querySelector('[type=submit]');
      const fd=new FormData(form);
      const get=k=>fd.get(k)?.trim()||'';
      try {
        const next=structuredClone(i);
        if(post) {
          const identifier=code||get('paymentCode');
          const ref=paymentReference(r,identifier,get('date'));
          if(!code) next.paymentCode=identifier;
          next.receipts.push({amount:cents(get('paid')),date:get('date'),ref});
        } else {
          for(const k of ['supplier','product','currency','expected','finished','credit']) next[k]=get(k);
          if(i.receipts.length) next.currency=i.currency;
          if(next.product!==i.product) delete next.paymentCode;
          next.number=number;
          if(!next.supplier||!next.number||!next.product) throw Error('Supplier, invoice number and product are required.');
          if(duplicateInvoice(rows,r,next)) throw Error('Invoice already recorded for this supplier. For another product on this PO, enter its distinct model.');

          next.link=fd.has('link');
          next.total=cents(get('total'));
          next.parts=[];
          if(get('deposit')||get('depositDate')) {
            if(!get('depositDate')) throw Error('Enter the deposit due date.');
            next.parts.push({kind:'Deposit',amount:cents(get('deposit')),date:get('depositDate')});
          }
          fd.getAll('partial').forEach((v,j)=>next.parts.push({kind:'Production',amount:cents(v),date:fd.getAll('when')[j]}));
        }
        const result=calculate(r,next);
        const reference=post?'Payment reference '+next.receipts.at(-1).ref+'\n':'';
        if(!confirm(reference+`Save ${next.supplier} / ${labelFor(r,next)} / ${next.product}? Remaining ${next.currency} ${money(result.balance)}`)) return;
        const updated=list.slice();
        updated[index<0?list.length:index]=next;
        const payment_plan=JSON.stringify(updated);
        if(payment_plan.length>100000) throw Error('This PO has reached its payment history limit.');
        submit.disabled=true;
        let failure;
        const ok=await Workspace.run(async()=>{
          const saved=await Workspace.command({action:'edit',po_id:r.id,expected_revision:r.revision,fields:{payment_plan}});
          if(saved?.payment_plan!==payment_plan) throw Error('Sync and verify before retrying.');
        },message=>{failure=message;});
        if(!ok) throw Error(failure||"Workspace busy. Retry after sync.");
        if(desk.contains(form)) overview();
      } catch(e) {form.querySelector('[role=alert]').textContent=e.message;submit.disabled=false;}
    };
  }
  async function click(e) {
    const action=e.target.closest('[data-pay]')?.dataset.pay;
    if(!action) return;
    const [key,n]=action.split(':');
    if (['add','open','close'].includes(key) && desk.querySelector('.invoiceEditor form[data-changed]') &&
        !confirm('Discard unsaved invoice or payment changes and go back?')) return;
    if(key==='inspect') {
      e.preventDefault();
      e.stopPropagation();
      inspectOrder(e.target.closest('[data-pay]'));
      return;
    }
    if(key==='invoice') {
      overview();
      desk.showModal();
      const target=document.getElementById('payInvoice'+n);
      target.closest('.planSupplier').open=true;
      target.open=true;
      target.querySelector('summary').focus();
      target.scrollIntoView({block:'center'});
    }
    if(key==='new'&&!desk.open) desk.showModal();
    if(key==='merge') mergeEditor(rows[n]);
    if(key==='supplierFiles') supplierFiles(rows[n]);
    if(key==='combine') combine(rows[n]);
    if(key==='close') desk.close();
    if(key==='open') {overview();if(!desk.open)desk.showModal();}
    if(key==='add') {
      editing=true;
      desk.innerHTML=button('open','← Back')+'<h2>Select purchase order</h2>'+(records.map((r,j)=>merged(r)?'':`<article>${poTitle(r)} · ${esc(r.supplier)} ${button('selected:'+j,'Select')}</article>`).join(' ')||'Create a purchase order first.');
    }
    if(key==='selected') editor(records[n],-1,false,'add');
    if(key==='new') editor(records[n],-1,false,e.currentTarget===bar?'close':'open');
    if(key==='post'||key==='edit') {
      const {r,i}=rows[n];
      editor(r,invoices(r).findIndex(v=>v.id===i.id),key==='post');
    }
    if(key==='notify') {
      if(localStorage.getItem('supplierAlerts')==='on') localStorage.removeItem('supplierAlerts');
      else if(window.Notification && await Notification.requestPermission()==='granted') localStorage.setItem('supplierAlerts','on');
      else return alert('Desktop notifications unavailable or blocked. In-app reminders remain active.');
      if(active) refresh(records);
    }
  }
  desk.oninput=event=>{
    const form=event.target.closest('.invoiceEditor form');
    if(form) form.dataset.changed='true';
  };
  bar.onclick=desk.onclick=click;
  desk.onclose=()=>{editing=false;desk.replaceChildren();};
  let day=today();
  setInterval(()=>{if(active && day!==today()){day=today();refresh(records);}},60000);
  window.Payments={refresh,unpaid:r=>linked(r)?!rows.some(x=>x.r.id===linked(r)&&x.i.members?.some(m=>m.id===r.id)&&!x.balance):invoices(r).some(i=>calculate(r,i).balance>0),
    clear(){const info=document.getElementById('paymentOrder');if(info?.open) info.close();info?.replaceChildren();active=false;records=[];rows=[];missing=[];bar.replaceChildren();desk.close();desk.replaceChildren();}};
})();

