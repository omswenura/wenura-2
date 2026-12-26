const test = require('node:test');
const assert = require('node:assert/strict');
const {stockTotals,checkMovement} = require('./public/stock');
const receipt = {date:'2026-11-10',sku:'A-RED',qty:30,kind:'IN',party:'Supplier',ref:'001'};
const shipment = {...receipt,kind:'OUT',party:'UAE',qty:12};
const rows = [receipt, shipment, {...shipment,party:'Sri Lanka',qty:5}, {...receipt,sku:'A-BLUE'}];
test('Nansha separates variants and combines both destinations',()=>{
  assert.deepEqual(stockTotals(rows).get('A-RED'),{sku:'A-RED',IN:30,OUT:17,balance:13});
  assert.equal(stockTotals(rows).get('A-BLUE').balance,30);
});
test('Nansha checks duplicate, backdated and excessive dispatches',()=>{
  assert.match(checkMovement(rows,shipment),/already/);
  const next = {...shipment,ref:'002',qty:13};
  assert.equal(checkMovement(rows,next),undefined);
  assert.match(checkMovement(rows,{...next,qty:14}),/Insufficient/);
  assert.match(checkMovement(rows,{...next,date:'2026-11-09'}),/Insufficient/);
  assert.match(checkMovement(rows,{...next,qty:0.5}),/whole/);
});

