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
  assert.match(bar.innerHTML,/<details class="payStrip"><summary>[^]*?Due now <b>5,000.00<\/b> · Outstanding <b>5,000.00<\/b>[^]*?1 reminder<\/b>[^]*?<\/summary>/);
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
  assert.match(desk.innerHTML,/<output[^>]*>TWS-2026-0001<\/output>/);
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
