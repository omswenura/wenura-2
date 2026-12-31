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

test('WX19 carton selection persists through remarking and full dispatch',()=>{
  const {cartonRange,selectionCode,decodeCartons,availableCartons}=require('./public/stock');
  const all=cartonRange('WX19-01 – WX19-05');
  assert.deepEqual(all,['WX19-01','WX19-02','WX19-03','WX19-04','WX19-05']);
  assert.equal(selectionCode(all,all),'0-4');
  assert.deepEqual(decodeCartons(all,'0-4'),all);
  const a={...receipt,id:'a',qty:2500,ref:'Snapshot R19 WX19-01 - WX19-05 SL QTY HAVE TO PACK | HAND FREE'};
  const b={...shipment,qty:1000,ref:'N1["NEW",2,0.2,1,"a",1,"0,2"]'};
  const {lots,records}=warehouseLots([a,b]);
  assert.deepEqual(records[1].picked,['WX19-01','WX19-03']);
  assert.deepEqual(availableCartons(lots[0]),['WX19-02','WX19-04','WX19-05']);
  assert.deepEqual(availableCartons({...lots[0],exits:[{}]}),[]);
});

test('snapshot packing subtracts only later dispatches',()=>{
  const a={...receipt,id:'a',date:'2026-12-26',ref:'Snapshot R7 A-01 - A-03 | Item'};
  const b={...shipment,qty:10,ref:'Snapshot R7 | Air | A-01'};
  const c={...shipment,qty:10,ref:'N1["A-02",1,0.1,1,"a",1]'};
  const pack={R7:[a.sku,20,2,0.2]};
  const lot=warehouseLots([a,b,c],pack).lots[0];
  assert.equal(lot.boxes,1);
  assert.equal(lot.volume,0.1);
  assert.equal(lot.left,10);
  assert.equal(warehouseLots([a,b],pack).lots[0].boxes,2);
});

test('CBM uses unrounded proportions and preserves the complete balance',()=>{
  const {cartonCBM}=require('./public/stock');
  assert.equal(cartonCBM(.65,5),.13);
  assert.equal(cartonCBM(.65,5,2),.26);
  assert.equal(cartonCBM(.65,5,5),.65);
  assert.equal(cartonCBM(1,3,2),.666667);
  assert.equal(cartonCBM(.143,4,3),.10725);
  assert.equal(cartonCBM(1,0),null);
  assert.equal(cartonCBM(.65,5,6),null);
  let remaining=1;
  for(let n=7;n>0;n--) remaining=+(remaining-cartonCBM(remaining,n)).toFixed(6);
  assert.equal(remaining,0);
});

test('piece allocation uses whole cartons and never invents uneven quantities',()=>{
  const {cartonPieces}=require('./public/stock');
  assert.deepEqual([0,1,2,3,4,5,6].map(n=>cartonPieces(2500,5,n)),[null,500,1000,1500,2000,2500,null]);
  assert.equal(cartonPieces(1500,3,2),1000);
  assert.equal(cartonPieces(701,7,2),null);
  assert.equal(cartonPieces(701,7,7),701);
  assert.equal(cartonPieces(500,0),null);
  assert.equal(cartonPieces(500,5,1.5),null);
});

test('Stock IN suggests catalogue and order suppliers even before the first receipt', () => {
  const {warehouseSupplierNames} = require('./public/stock');
  assert.deepEqual(warehouseSupplierNames(['AC 10',' AC 2 '], ['ac  2','Beta',null], []), ['AC 2','AC 10','Beta']);
  assert.deepEqual(warehouseSupplierNames([], ['  ',undefined], ['Nova','NOVA','x'.repeat(121)]), ['Nova']);
});

test('Receipt marks count both endpoints without expanding large ranges',()=>{
  const {shippingRange,cartonRange}=require('./public/stock');
  for(const separator of [' - ',' – ','—','-']){
    const mark=' WX19-07'+separator+'WX19-10 ';
    assert.equal(shippingRange(mark).count,4);
    assert.deepEqual(cartonRange(mark),['WX19-07','WX19-08','WX19-09','WX19-10']);
  }
  assert.equal(shippingRange('WX19-07 - WX19-07').count,1);
  assert.equal(shippingRange('WX19-001 - WX19-600').count,600);
  for(const mark of ['WX19-07','WX19-10 - WX19-07','WX19-07 - WX20-10','WX19-07 - '])
    assert.equal(shippingRange(mark),null);
});

test('Receipt quantity follows the last edited field and carton range',()=>{
  const {receiptPieces,shippingRange}=require('./public/stock');
  const f={cartons:{value:''},qty:{value:''},perBox:{value:'250'}};
  const calculate=receiptPieces(f);
  calculate('perBox');
  assert.equal(f.qty.value,'');
  f.cartons.value=shippingRange('WX19-07 – WX19-10').count;
  assert.equal(calculate(),'4 × 250 = 1000 pieces.');
  assert.equal(f.qty.value,1000);
  f.cartons.value=5; calculate(); assert.equal(f.qty.value,1250);
  f.qty.value=500; calculate('qty'); assert.equal(f.perBox.value,100);
  f.cartons.value=3; calculate(); assert.equal(f.perBox.value,'');
  assert.equal(f.qty.value,500);
  for(const value of ['','-1','1.5','999999999']){
    f.perBox.value=value; calculate('perBox'); assert.equal(f.qty.value,'');
  }
});

test('Nansha preserves actual PCS and CBM across mixed carton dispatches',()=>{
  const {cartonSum,cartonDefaults,warehouseLots,pickedCartons,availableCartons}=require('./public/stock');
  const mark='WX19-07 - WX19-10';
  const items=cartonDefaults(mark,1000,0.4);
  assert.equal(items.length,4);
  assert.deepEqual(cartonSum(cartonDefaults(mark,1000,0.333333)),{qty:1000,cbm:0.333333});
  assert.equal(cartonSum(cartonDefaults(mark,901,0.4)),null);
  items[3]={name:'WX19-10',qty:150,micros:65000};
  assert.deepEqual(cartonSum(items),{qty:900,cbm:0.365});
  const incoming={...receipt,id:'a',qty:900,ref:'N1'+JSON.stringify([mark,4,0.365,1,'Buds']),cartonData:JSON.stringify(items)};
  const lot=warehouseLots([incoming]).lots[0];
  assert.deepEqual(cartonSum(pickedCartons(lot,['WX19-10'])),{qty:150,cbm:0.065});
  assert.deepEqual(cartonSum(pickedCartons(lot,availableCartons(lot))),{qty:900,cbm:0.365});
  const sent={...shipment,id:'b',qty:400,ref:'N1'+JSON.stringify(['Dispatch',2,0.165,1,'a',1,'0,3'])};
  const partial=warehouseLots([sent,incoming]).lots[0];
  assert.deepEqual(availableCartons(partial),['WX19-08','WX19-09']);
  assert.equal(partial.left,500);assert.equal(partial.volume,0.2);
  assert.throws(()=>pickedCartons(partial,['WX19-10']));
  const rest={...shipment,id:'c',qty:500,ref:'N1'+JSON.stringify(['Rest',2,0.2,1,'a',0,'1-2'])};
  const empty=warehouseLots([incoming,sent,rest]).lots[0];
  assert.deepEqual([empty.left,empty.boxes,empty.volume],[0,0,0]);
  assert.throws(()=>warehouseLots([{...incoming,qty:901}]));
  assert.throws(()=>warehouseLots([incoming,{...sent,qty:450}]));
});

test('Mixed cartons report PCS independently while volume is incomplete',()=>{
  const {cartonMetric,cartonMicros}=require('./public/stock');
  const items=[500,500,400,500].map((qty,i)=>({name:'WX19-'+String(i+7).padStart(2,'0'),qty,micros:i===2?cartonMicros('0.05'):0}));
  const p=cartonMetric(items,'qty');
  assert.equal(p.total,1900);assert.equal(p.standard,500);
  assert.deepEqual(p.exceptions.map(x=>x.name),['WX19-09']);
  const partial=cartonMetric(items,'micros');
  assert.equal(partial.total,null);assert.equal(partial.standard,null);
  for(const x of items)if(!x.micros)x.micros=cartonMicros('0.060001');
  const v=cartonMetric(items,'micros');
  assert.equal(v.total,230003);assert.equal(v.standard,60001);
  assert.deepEqual(v.exceptions.map(x=>x.name),['WX19-09']);
  items[0].qty=400;
  assert.equal(cartonMetric(items,'qty').standard,null);
  const chosen=cartonMetric(items,'qty',500);
  assert.equal(chosen.total,1800);assert.deepEqual(chosen.exceptions.map(x=>x.name),['WX19-07','WX19-09']);
  assert.equal(cartonMicros('0.0000009'),0);
  items[0].qty=0;
  assert.equal(cartonMetric(items,'qty').total,null);
  assert.equal(cartonMetric(items,'micros').total,230003);
});

test('CBM per box updates totals and preserves manual carton volumes',()=>{
  const {applyBoxVolume,receiptVolume,cartonMicros,cartonSum}=require('./public/stock');
  const rows=[500,500,400,500].map(qty=>({qty,cbm:{value:''}}));
  const sum=()=>cartonSum(rows.map(r=>({qty:r.qty,micros:cartonMicros(r.cbm.value)})));
  applyBoxVolume(rows,'0.06');
  assert.equal(sum().cbm,0.24);
  rows[2].cbm.value='0.05';rows[2].customVolume=true;
  applyBoxVolume(rows,'0.070001');
  assert.deepEqual(sum(),{qty:1900,cbm:0.260003});
  applyBoxVolume(rows,'');
  assert.equal(sum(),null);assert.equal(rows[2].cbm.value,'0.05');
  applyBoxVolume(rows,'0.06');
  assert.equal(sum().cbm,0.23);
  assert.equal(receiptVolume('0.060001',4),0.240004);
  assert.equal(receiptVolume('0.06',0),'');
  assert.equal(receiptVolume('0.0000001',4),'');
});

test('Four-carton receipt round trips through the original warehouse movement schema',async()=>{
  const {packReceipt,warehouseLots,saveMovement}=require('./public/stock');
  const items=[500,500,400,500].map((qty,i)=>({name:'WX19-'+String(i+7).padStart(2,'0'),qty,micros:i===2?50000:60000}));
  const move=packReceipt({...receipt,id:'one',qty:1900,before:0,microsStandard:60000,
    ref:'N1'+JSON.stringify(['WX19-07 - WX19-10',4,0.23,1,'WITH BUDS']),cartonData:JSON.stringify(items)});
  assert.ok(move.ref.length<=120);assert.equal(move.cartonData,undefined);
  assert.deepEqual(Object.keys(move).sort(),['before','date','id','kind','party','qty','ref','sku']);
  const history=[];
  const api={stockHistory:async()=>history,postStock:async m=>{history.push(m);throw Error('lost response')}};
  await saveMovement(api,move);
  await saveMovement(api,move,true);
  assert.equal(history.length,1);
  const lot=warehouseLots(history).lots[0];
  assert.deepEqual(lot.details,items);
  assert.equal(lot.microsStandard,60000);
  assert.equal(lot.volume,0.23);
  assert.equal(lot.left,1900);
});
test('Rejected saves can retry safely without duplicating stock',async()=>{
  const {saveMovement}=require('./public/stock');
  const move={...receipt,id:'new',before:0,ref:'N1["M",1,0.1,1,"Product"]'};
  let history=[];
  const api={stockHistory:async()=>history,postStock:async()=>{throw Object.assign(Error(),{status:403})}};
  await assert.rejects(saveMovement(api,move),/denied/);
  api.postStock=async m=>history.push(m);
  await saveMovement(api,move,true);
  await saveMovement(api,move,true);
  await assert.rejects(saveMovement(api,{...move,id:'other'},true),/already appears/);
  assert.equal(history.length,1);
});

test('Overlong mixed receipts are blocked before submitting to Firebase',()=>{
  const {packReceipt,cartonDefaults}=require('./public/stock');
  const items=cartonDefaults('WX19-01 - WX19-20',2000,1);
  items.forEach((item,i)=>item.qty+=i);
  assert.equal(packReceipt({ref:'N1["WX19-01 - WX19-20",20,1,1,"Product"]',cartonData:JSON.stringify(items)}),null);
});

test('Dashboard totals count only remaining stock and keep six decimal precision',()=>{
  const {warehouseSummary}=require('./public/stock');
  assert.deepEqual(warehouseSummary([]),{cartons:0,cbm:0});
  const lots=[{left:1900,boxes:4,volume:0.23},{left:0,boxes:0,volume:0},{left:1,boxes:1,volume:0.000001}];
  assert.deepEqual(warehouseSummary(lots),{cartons:5,cbm:0.230001});
  lots[0]={left:1500,boxes:3,volume:0.18};
  assert.deepEqual(warehouseSummary(lots),{cartons:4,cbm:0.180001});
  lots[0].volume=null;
  assert.deepEqual(warehouseSummary(lots),{cartons:4,cbm:null});
  lots[0].boxes=null;
  assert.equal(warehouseSummary(lots).cartons,null);
});
