const test=require('node:test');
const assert=require('node:assert/strict');
const {calculate,cents,totals}=require('./public/payments');
const r={workflow:{steps:[{id:'charger-dispatch-materials'}]},template:'charger',done:{}};
const i={currency:'USD',total:cents('100.10'),link:true,parts:[
  {kind:'Deposit',date:'2026-01-01',amount:2000},
  {kind:'Production',date:'2026-01-15',amount:3000}],receipts:[{amount:1500}]};
const at=(invoice,record=r)=>calculate(record,invoice,'2026-01-10');
test('partial deposit and future production amount',()=>{
  assert.equal(at(i).due,500);
  assert.equal(at(i).balance,8510);
  assert.equal(at(i).overdue,500);
  assert.equal(at({...i,parts:[]}).due,0);
});
test('dispatch alerts persist until fully paid and credit overrides packing',()=>{
  const packed={...r,done:{'charger-dispatch-packed':true,'charger-dispatch-payment':true}};
  const x={...i,parts:[]};
  assert.equal(at(x).alert,true);
  assert.equal(at(x,packed).due,8510);
  assert.equal(at({...x,link:false},packed).due,0);
  assert.equal(at({...x,credit:'2026-02-01'},packed).due,0);
  assert.equal(at({...x,credit:'2026-01-10'},packed).due,8510);
  assert.equal(at({...x,receipts:[{amount:10010}]},packed).alert,false);
});
test('independent invoice balances and currency totals',()=>{
  const summary=totals([at(i),at({...i,parts:[],finished:'2026-01-09'}),at({...i,currency:'CNY'})]);
  assert.match(summary,/USD · Due now 90.10 · Outstanding 170.20/);
  assert.match(summary,/CNY · Due now 5.00 · Outstanding 85.10/);
  assert.throws(()=>at({...i,total:1000}));
  assert.throws(()=>at({...i,receipts:[{amount:10011}]}));
  assert.throws(()=>cents('0.001'));
});
test('dashboard splits paid, due and future without counting outstanding twice',()=>{
  const bar={},desk={},window={};
  require('node:vm').runInNewContext(require('node:fs').readFileSync('public/payments.js','utf8'),{
    document:{getElementById:id=>id==='paymentBar'?bar:desk},window,Workspace:{connected:true},
    localStorage:{getItem:()=>null},esc:String,setInterval:()=>{}
  });
  const invoice={...i,total:1000000,parts:[],finished:'2026-01-01',receipts:[{amount:500000}],product:'AC SERIOUS',number:'1',supplier:'Test'};
  window.Payments.refresh([{...r,payment_plan:JSON.stringify([invoice])}]);
  assert.match(bar.innerHTML,/10,000.00 invoiced/);
  assert.match(bar.innerHTML,/50% paid/);
  assert.match(bar.innerHTML,/<details class="payStrip"><summary>[^]*?Due now <b>5,000.00<\/b><\/strong> <strong>Outstanding <b>5,000.00<\/b>[^]*?1 reminder<\/b>[^]*?<\/summary>/);
  assert.match(bar.innerHTML,/data-pay="invoice:0"/);
  assert.match(bar.innerHTML,/Not yet due<\/span><b>0.00/);
});

test('invoice numbers follow PO numbers and retain saved references',()=>{
  const {invoiceNumber,duplicateInvoice}=require('./public/payments');
  const order={id:'po1',po:'OMS-2026-0001'};
  assert.equal(invoiceNumber(order),order.po);
  assert.equal(invoiceNumber(order,{number:'OLD-1'}),'OLD-1');
  const item={id:'a',supplier:'Factory',product:'Model A',number:order.po};
  const rows=[{r:order,i:item}];
  assert.equal(duplicateInvoice(rows,order,item),false);
  assert.equal(duplicateInvoice(rows,order,{...item,id:'b',product:' model  a '}),true);
  assert.equal(duplicateInvoice(rows,order,{...item,id:'b',product:'Model B'}),false);
  assert.equal(duplicateInvoice(rows,{id:'po2',po:'OTHER'},item),true);
});

test('Add invoice renders the selected PO without requiring an invoice input',async()=>{
  const bar={},form={querySelector:()=>({})},desk={showModal(){this.open=true},querySelector:()=>form},window={};
  require('node:vm').runInNewContext(require('node:fs').readFileSync('public/payments.js','utf8'),{
    document:{getElementById:id=>id==='paymentBar'?bar:desk},window,Workspace:{connected:true},
    localStorage:{getItem:()=>null},esc:v=>v??'',setInterval:()=>{},FormData:class {get(){return ""}},crypto:require('node:crypto')
  });
  window.Payments.refresh([{...r,po:'TWS-2026-0001',name:'AC SERIOUS',supplier:'1703 BLUETOOTH',currency:'USD'}]);
  await desk.onclick({target:{closest:()=>({dataset:{pay:'new:0'}})}});
  assert.match(desk.innerHTML,/data-number="TWS-2026-0001"[^>]*><span>PO<\/span>TWS-2026-0001<\/button>/);
  assert.doesNotMatch(desk.innerHTML,/<input name="number"/);
});

test('scheduled instalments do not count as money paid',()=>{
  const {paymentSplit}=require('./public/payments');
  assert.deepEqual(paymentSplit('100.50',['20','10.50'],[{amount:500}]),[3050,7000,9550]);
  assert.deepEqual(paymentSplit('100',[''],[]),[0,10000,10000]);
  assert.throws(()=>paymentSplit('100',['70','31'],[]));
});

test('automatic references use SKU, series, payment date and a PO-wide sequence',()=>{
  const {referenceCode,paymentReference}=require('./public/payments');
  const record={po:'TWS-2026-0001',name:'AC Series',series_items:[{model:'Mini',sku:'AC-10'}]};
  assert.equal(referenceCode(record,{product:'Mini'}),'AC-10');
  assert.equal(referenceCode(record,{product:'AC Series'}),'AC Series');
  assert.equal(referenceCode({}, {product:'T34'}),'T34');
  assert.equal(referenceCode({}, {product:'Wireless earbuds'}),'');
  assert.equal(referenceCode({}, {paymentCode:'X10'}),'X10');
  const first=paymentReference(record,'AC-10','2025-01-23');
  assert.equal(first,'AC-10 / 2025-01-23 / TWS-2026-0001 / 01');
  record.payment_plan=JSON.stringify([{receipts:[{ref:first}]}]);
  assert.equal(paymentReference(record,'AC-10','2025-01-23'),first.slice(0,-1)+'2');
  assert.equal(paymentReference(record,'AC-10','2025-01-24'),first.replace('01-23','01-24'));
  assert.throws(()=>paymentReference(record,' ','2025-01-23'));
  assert.throws(()=>paymentReference(record,'AC-10','2025-02-30'));
});

test('one supplier payment allocates exactly once per selected invoice',()=>{
  const {combinedPayment}=require('./public/payments');
  const invoice=id=>({...i,id,number:id,product:'T'+id,supplier:'Supplier',receipts:[]});
  const order=(id,items)=>({...r,id,po:id,revision:1,payment_plan:JSON.stringify(items)});
  const one=invoice('1'),two=invoice('2'),three=invoice('3'),four=invoice('4');
  const first=order('PO1',[one,two,four]),second=order('PO2',[three]);
  const lines=[{r:first,i:one,amount:10010},{r:first,i:two,amount:2000},{r:second,i:three,amount:2500}];
  const build=items=>combinedPayment(items,'2025-01-01','11112222-3333');
  const plan=build(lines);
  assert.equal(plan.total,14510);
  assert.equal(plan.edits.length,2);
  const [x,y,z]=JSON.parse(plan.edits[0].fields.payment_plan);
  assert.equal(calculate(first,x).balance,0);
  assert.equal(calculate(first,y).balance,8010);
  assert.equal(z.receipts.length,0);
  assert.equal(x.receipts[0].ref,JSON.parse(plan.edits[1].fields.payment_plan)[0].receipts[0].ref);
  assert.equal(x.receipts[0].groupTotal,14510);
  assert.throws(()=>build(lines.slice(0,1)));
  assert.throws(()=>build([lines[0],lines[0]]));
  assert.throws(()=>build([lines[0],{...lines[1],amount:10011}]));
  for(const change of [{supplier:'Other'},{currency:'CNY'}])
    assert.throws(()=>build([lines[0],{...lines[1],i:{...two,...change}}]),/one supplier/);
});
test('combined saves use one atomic commit and reject a stale PO before writing',async()=>{
  const context={WenuraDrive:{create:()=>({})},crypto:require('node:crypto')};
  require('node:vm').runInNewContext(require('node:fs').readFileSync('public/spark-workspace.js','utf8'),context);
  const commits=[];
  const request=async(url,options)=>{
    if(url.endsWith(':commit')) return commits.push(JSON.parse(options.body).writes);
    if(url.includes('/sparkRequests/')) throw {status:404};
    const id=url.split('/').pop();
    return {updateTime:'version-'+id,fields:{id:{stringValue:id},po_number:{stringValue:id},revision:{integerValue:'1'}}};
  };
  const api=context.WenuraSpark.connect({config:{projectId:'test'},request,headers:async()=>({})});
  const edits=['a','b'].map(po_id=>({action:'edit',po_id,expected_revision:1,fields:{payment_plan:'[]'}}));
  await api.recordGroup(edits);
  assert.equal(commits.length,1);
  assert.equal(commits[0].length,4);
  assert.equal(commits[0][2].currentDocument.updateTime,'version-b');
  edits[1].expected_revision=2;
  await assert.rejects(api.recordGroup(edits),/revision conflict/);
  assert.equal(commits.length,1);
});

test('series quantity mismatch shows the model subtotal without creating an invoice',()=>{
  const {orderCheck}=require('./public/payments');
  const order={quantity:2000,currency:'USD',series_items:Array(3).fill({quantity:2000,unit_price:12.5})};
  assert.match(orderCheck(order),/PO 2,000 pcs · Model lines 6,000 pcs · USD 75,000.00 before extras/);
  assert.equal(order.payment_plan,undefined);
});

test('one confirmed invoice and one pending PO appear together without adding a balance',async()=>{
  const bar={},desk={showModal(){},querySelector(){return null}},window={};
  require('node:vm').runInNewContext(require('node:fs').readFileSync('public/payments.js','utf8'),{
    document:{getElementById:id=>id==='paymentBar'?bar:desk},window,Workspace:{connected:true},
    localStorage:{getItem:()=>null},esc:v=>v??'',setInterval:()=>{}
  });
  const supplier='Test supplier';
  const invoice={...i,id:'one',supplier,product:'A',number:'1',receipts:[{date:'2026-12-30',ref:'Long product series + Another model / 2026-12-30 / PO1 / 01',amount:1500}]};
  window.Payments.refresh([{...r,po:'PO1',supplier,payment_plan:JSON.stringify([invoice])},{...r,po:'PO4',supplier,name:'B'}]);
  await bar.onclick({target:{closest:()=>({dataset:{pay:'open'}})}});
  assert.match(desk.innerHTML,/id="planSearch"/);
  assert.match(desk.innerHTML,/id="planFilter"/);
  assert.equal(desk.innerHTML.match(/class="planFigures"/g).length,1);
  assert.match(desk.innerHTML,/class="billLedger"/);
  assert.match(desk.innerHTML,/01 Jan 2026/);
  assert.match(desk.innerHTML,/30 Dec 2026[^]*Another model[^]*poBadge[^]*PO1<\/button> \/ 01/);
  assert.match(desk.innerHTML,/<strong><span>USD<\/span> 15.00<\/strong>/);
  assert.match(desk.innerHTML,/Test supplier<\/h3>[^]*<b>A<\/b><small>[^]*?poBadge[^]*?PO1<\/button><\/small>[^]*PO4<\/button> · B[^]*Amount unconfirmed/);
  assert.doesNotMatch(desk.innerHTML,/data-pay="combine:|POs without invoices ·/);
});

test('merged invoice keeps one shared total, history and settlement for both orders',()=>{
  const {mergedPlan,linked}=require('./public/payments');
  const supplier='Shared supplier';
  const invoice={...i,id:'inv',supplier,number:'1',product:'Series A',total:28750000,parts:[],receipts:[{amount:500000,ref:'one'},{amount:2000000,ref:'two'}]};
  const first={...r,id:'first',revision:1,po:'PO1',payment_plan:JSON.stringify([invoice])};
  const second={...r,id:'second',revision:2,po:'PO2',supplier,currency:'USD',name:'Series B'};
  const make=p=>mergedPlan({r:first,i:invoice},[p],28750000);
  const result=make(second);
  assert.equal(result.paid,2500000);
  assert.equal(result.balance,26250000);
  const [item]=JSON.parse(result.edits[0].fields.payment_plan);
  assert.deepEqual(item.members.map(m=>m.po),['PO1','PO2']);
  assert.equal(linked(result.edits[1].fields),'first');
  item.receipts.push({amount:result.balance});
  assert.equal(calculate(first,item).balance,0);
  assert.throws(()=>make({...second,currency:'CNY'}));
  assert.throws(()=>make({...second,supplier:'Other'}));
  assert.throws(()=>make({...second,...result.edits[1].fields}));
  assert.equal(make({...second,payment_plan:JSON.stringify([{...invoice,receipts:[{amount:100,ref:'three'}]}])}).paid,2500100);
});

test('search finds the second merged PO and respects invoice status',()=>{
  const {planMatch}=require('./public/payments');
  const match=(mode,q)=>planMatch('Supplier A','PO1 Model A PO4 Model B','due',mode,q);
  assert.ok(match('open',' po4 '));
  assert.ok(match('due','model b'));
  assert.ok(match('all','supplier a'));
  assert.ok(!match('paid','PO4'));
  assert.ok(!match('all','PO9'));
});

test('PO drill-down requires a unique number and matching stored ID',()=>{
  const {resolveOrder}=require('./public/payments');
  const a={id:'a',po:'TWS-2026-0001'},b={id:'b',po:'TWS-2026-0004'};
  assert.equal(resolveOrder([b,a],a.po,'a'),a);
  assert.equal(resolveOrder([a,b],b.po,'b'),b);
  assert.equal(resolveOrder([a,b],b.po,'a'),null);
  assert.equal(resolveOrder([a],b.po,'b'),null);
  assert.equal(resolveOrder([a,{...b,po:a.po}],a.po,'a'),null);
  assert.equal(resolveOrder([a,b],'0001','a'),null);
});

test('supplier documents are scoped by invoice and retained across a merge',()=>{
  const {invoiceFiles}=require('./public/payments');
  const file=id=>({id,status:'ready',category:'invoice'});
  const owner={id:'a',po:'A',attachments:[file('first'),file('unrelated'),{...file('pending'),status:'pending'}]};
  const child={id:'b',po:'B',attachments:[file('second')],payment_plan:JSON.stringify([{mergedInto:'a',previous:{documentIds:['second']}}])};
  const invoice={documentIds:['first','pending'],members:[{id:'a',po:'A'},{id:'b',po:'B'}]};
  const result=invoiceFiles([owner,child],owner,invoice);
  assert.deepEqual(result.map(x=>x.file.id),['first','second']);
  assert.equal(invoiceFiles([owner,child],owner,{id:'different'}).length,0);
});
test('supplier file and exact invoice link are finalized atomically after private upload',async()=>{
  const commits=[],uploads=[];
  const context={WenuraDrive:{create:()=>({reserve:async()=>'key',upload:async(...args)=>uploads.push(args)})},WenuraVault:{decodeFile:()=>({})}};
  require('node:vm').runInNewContext(require('node:fs').readFileSync('public/spark-workspace.js','utf8'),context);
  const plan=[{id:'one',total:150},{id:'two',total:200}];
  const request=async(url,options)=>{
    if(url.endsWith(':commit')) return commits.push(JSON.parse(options.body).writes);
    if(url.includes('/sparkRequests/')) throw {status:404};
    if(url.includes('/attachments/')){
      if(!commits.length) throw {status:404};
      return {updateTime:'file-version',fields:commits[0][0].update.fields};
    }
    return {updateTime:'po-version',fields:{id:{stringValue:'po'},po_number:{stringValue:'PO1'},revision:{integerValue:'1'},payment_plan:{stringValue:JSON.stringify(plan)}}};
  };
  const api=context.WenuraSpark.connect({config:{projectId:'test'},request,headers:async()=>({})});
  await api.submit({id:'doc',kind:'document',finishId:'receipt',command:{po_id:'po',invoice_id:'two',category:'invoice',size:100,name:'invoice.pdf'}});
  assert.equal(uploads.length,1);
  assert.equal(commits[1].length,3);
  const updated=JSON.parse(commits[1][0].update.fields.payment_plan.stringValue);
  assert.deepEqual(updated,[plan[0],{...plan[1],documentIds:['doc']}]);
  assert.equal(commits[1][2].update.fields.status.stringValue,'ready');
});
