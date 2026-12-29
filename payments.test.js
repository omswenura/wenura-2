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
