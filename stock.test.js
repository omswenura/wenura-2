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


const {warehouseLots,validateDispatch}=require('./public/stock');
test('receipt allocation keeps suppliers separate and reads snapshot marks',()=>{
  const a={...receipt,id:'a',ref:'Snapshot R7 WX03-161 - WX03-165 | TWS'};
  const b={...receipt,id:'b',party:'Second',ref:'N1["B",3,0.3,1,"TWS"]'};
  const c={...shipment,ref:'Snapshot R7 | Air | WX03-161'};
  const d={...shipment,qty:10,ref:'N1["DX",1,0.1,1,"b",1]'};
  const {lots,records}=warehouseLots([a,b,c,d]);
  assert.equal(lots[0].left,18);
  assert.equal(lots[0].mark,'WX03-161 - WX03-165');
  assert.equal(lots[1].left,20);
  assert.equal(lots[1].boxes,2);
  assert.equal(lots[1].volume,0.2);
  assert.equal(records[3].supplier,'Second');
  assert.equal(records[3].method,'Sea freight');
  assert.ok(validateDispatch(lots[1],21,2,0.2,b.date));
  assert.ok(validateDispatch(lots[1],10,3,0.1,b.date));
  assert.equal(validateDispatch(lots[1],20,2,0.2,b.date),undefined);
});
