(() => {
  const today = () => new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Colombo'}).format(new Date());
  function cents(value) {
    if (!/^\d{1,11}(\.\d{1,2})?$/.test(value)) throw Error('Enter an amount with up to two decimals.');
    const [whole, fraction=''] = value.split('.');
    return Number(whole)*100 + Number(fraction.padEnd(2,'0'));
  }
  const money = n => (n/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  const invoices = r => JSON.parse(r.payment_plan || '[]');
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
  function paymentSplit(total, amounts, receipts) {
    const value=cents(total);
    const planned=amounts.reduce((sum,n)=>sum+(n?cents(n):0),0);
    const paid=receipts.reduce((sum,p)=>sum+p.amount,0);
    if(planned>value) throw Error('Deposit and instalments exceed the invoice total.');
    if(paid>value) throw Error('Recorded payments exceed the invoice total.');
    return [planned,value-planned,value-paid];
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
  if(typeof module!=='undefined') {module.exports={referenceCode,paymentReference,calculate,cents,totals,byCurrency,paymentSplit,invoiceNumber,duplicateInvoice};return;}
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
    const entries=ordered.map(x=>{
      const {i}=x;
      const label=x.overdue?'Overdue':x.due?'Due now':'Review';
      const when=x.pending[0]?.date;
      const reason=x.due?i.currency+' '+money(x.due):i.credit?'Credit due '+i.credit:'Check production';
      return `<button type="button" class="payRow" data-pay="invoice:${rows.indexOf(x)}">
        <span class="payTag p${priority(x)}">${label}</span>
        <span><b>${esc(i.product)}</b><small>${esc(i.supplier)} · Invoice ${esc(i.number)}</small></span>
        <span><b>${esc(reason)}</b><small>${x.due&&when&&when!=='0000'?esc(when):'View invoice'} &rsaquo;</small></span></button>`;
    });
    for(const r of gaps) entries.push(`<button type="button" class="payRow" data-pay="new:${records.indexOf(r)}"><span class="payTag p2">Missing</span><span>${title(r)}</span><span>Add invoice &rsaquo;</span></button>`);
    const amounts=[...byCurrency(rows)].map(([code,t])=>
      `<span><b>${esc(code)}</b> Due now <b>${money(t.due)}</b> · Outstanding <b>${money(t.balance)}</b></span>`).join('');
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
      rows=data.flatMap(r=>invoices(r).map(i=>calculate(r,i)));
      missing=data.filter(r=>!invoices(r).length);
      const alerts=rows.filter(x=>x.alert);
      const gaps=missing.filter(r=>stage(r).final);
      const names=[...alerts.map(x=>x.i.number+' · '+x.i.product),...gaps.map(r=>r.po+' needs invoice')];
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
  function overview() {
    editing=false;
    const groups=new Map();
    for(const row of rows) {
      const key=row.i.supplier.trim().toLowerCase();
      if(!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(row);
    }
    const rank=x=>!x.balance?3:x.due?0:x.alert?1:2;
    desk.innerHTML=`<header>${button('close','Close')}<h2>Purchasing payment plan</h2></header>
      <p>${today()} · Sri Lanka · ${Workspace.connected?'Last synced records':'Offline · partial records only'}</p>
      <article><b>All recorded invoices</b>${chart(rows)}
      Outstanding includes future payments. Totals exclude unentered invoices. Sync before paying.</article>
      ${button('add','+ Add invoice')} ${button('notify',localStorage.getItem('supplierAlerts')==='on'?'Disable desktop alerts':'Enable desktop alerts')}
      <p>Daily alerts while open. Confirm each finish date for payment order. Credit balances follow the agreed due date.</p>
      ${[...groups.values()].map(group=>`<h3>${esc(group[0].i.supplier)}</h3>${chart(group)}
      ${group.sort((a,b)=>rank(a)-rank(b)||(a.i.finished||'9999').localeCompare(b.i.finished||'9999')).map(x=>{
        const {i,r}=x,idx=rows.indexOf(x);
        return `<article tabindex="-1" id="payInvoice${idx}"><strong>${esc(i.number)} · ${esc(i.product)} · ${esc(i.currency)} ${money(i.total)}</strong>
        <p>${title(r)} · Expected ${esc(i.expected||'—')} · Finished ${esc(x.finish||'Unconfirmed')}</p>${timeline(r)}
        <p><b>${!x.balance?'Settled':x.overdue?'Overdue '+money(x.overdue):x.due?'Payment due':x.alert?'Review production / credit terms':'Scheduled'}</b>
        · Due now ${money(x.due)} · Outstanding ${money(x.balance)} · Paid ${money(x.paid)}</p>
        ${x.pending.map(p=>esc(p.kind)+' '+money(p.left)+' · '+esc(p.date==='0000'?'Due on packing':p.date||'On completion')).join('<br>')}
        <details><summary>Schedule & payment history</summary>
        ${i.parts.map(p=>esc(p.date+' · '+p.kind)+' '+money(p.amount)).join('<br>')}
        <p>Final balance · ${esc(i.credit||'On completion')}</p>
        ${i.receipts.map(p=>esc(p.date+' · '+p.ref)+' · '+money(p.amount)).join('<br>')}</details>
        ${button('edit:'+idx,'Edit invoice')} ${x.balance?button('post:'+idx,'Record payment'):''}</article>`;
      }).join('')}`).join('')}
      <h3>POs without invoices · ${missing.length}</h3>
      ${missing.map(r=>`<article>${title(r)} · ${esc(r.supplier)}<p>${timeline(r)}</p>${button('new:'+records.indexOf(r),'Add invoice')}</article>`).join('')}`;
  }
  const field=(name,label,value='',type='text',extra='required')=>
    `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" maxlength="120" ${extra}></label>`;
  const amount=(name,label,n,extra='required')=>field(name,label,n==null?'':(n/100).toFixed(2),'number','min="0.01" step="0.01" '+extra);
  function editor(r,index=-1,post=false,back='open') {
    editing=true;
    const list=invoices(r);
    const number=invoiceNumber(r,list[index]);
    const i=list[index]||{number,id:crypto.randomUUID(),supplier:r.supplier,product:r.name,currency:r.currency,parts:[],receipts:[],link:!list.length&&!r.series_items?.length};
    const code=post?referenceCode(r,i):'';
    const deposit=i.parts.find(p=>p.kind==='Deposit');
    desk.innerHTML=`<div class="invoiceEditor">
      <div class="invoiceHead">
        <div>${button(back,'← Back')}<h2>${post?'Record payment':index<0?'New invoice':'Edit invoice'}</h2></div>
        <div class="invoiceId">${index<0?'Invoice number · From PO':'Invoice number'}<output>${esc(number)}</output></div>
      </div>
      <form>${post?`<section><h3>${esc(i.product)} · ${esc(i.supplier)}</h3>
        <p>${esc(i.currency)} ${money(calculate(r,i).balance)} outstanding. Payments cover the earliest scheduled amounts first.</p>
        <div class="payGrid">${amount('paid','Amount paid')}${field('date','Payment date',today(),'date','required max="'+today()+'"')}
        </div>
        ${code?'':field('paymentCode','Product code or series (saved for this invoice)')}
        <div class="invoicePreview" style="margin:14px 0 0"><div>Payment reference · Automatic
        <b><output id="paymentReference" aria-live="polite"></output></b></div></div></section>`:`
        <section><h3><span>01</span> Invoice details</h3>
          <div class="payGrid identity">${field('supplier','Supplier',i.supplier)}${field('product','Product / model',i.product)}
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
        if(!confirm(reference+`Save ${next.supplier} / ${next.number} / ${next.product}? Remaining ${next.currency} ${money(result.balance)}`)) return;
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
    if(key==='invoice') {
      overview();
      desk.showModal();
      const target=document.getElementById('payInvoice'+n);
      target.focus();
      target.scrollIntoView({block:'center'});
    }
    if(key==='new'&&!desk.open) desk.showModal();
    if(key==='close') desk.close();
    if(key==='open') {overview();if(!desk.open)desk.showModal();}
    if(key==='add') {
      editing=true;
      desk.innerHTML=button('open','← Back')+'<h2>Select purchase order</h2>'+(records.map((r,j)=>button('selected:'+j,title(r)+' · '+esc(r.supplier))).join(' ')||'Create a purchase order first.');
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
  window.Payments={refresh,unpaid:r=>invoices(r).some(i=>calculate(r,i).balance>0),
    clear(){active=false;records=[];rows=[];missing=[];bar.replaceChildren();desk.close();desk.replaceChildren();}};
})();

