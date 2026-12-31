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
  if (same.some(m => m.kind === move.kind && (!move.ref.startsWith('N1[')||m.date===move.date) && m.ref.toUpperCase() === move.ref.toUpperCase() && m.party.toUpperCase() === move.party.toUpperCase()))
    return 'This SKU and reference already exist for that movement and supplier or destination. Check history.';
  let qty = 0;
  for (const m of [...same, move].sort((a,b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind))) {
    qty += m.kind === 'IN' ? m.qty : -m.qty;
    if (qty < 0) return 'Insufficient stock on ' + m.date + '. Check dates and quantities.';
  }
}


// Versioned reference fits the existing private ledger schema. OUT links to its immutable IN.
function shippingRange(mark){
  const m=/^(.+?-)(\d+)\s*[-–—]\s*(.+?-)(\d+)$/.exec(mark.trim());
  if(!m||m[1]!==m[3])return null;
  const count=Number(m[4])-Number(m[2])+1;
  if(!Number.isSafeInteger(+m[4])||count<1||count>999999999)return null;
  return {m,count};
}
function cartonRange(mark){
  const range=shippingRange(mark);
  if(!range||range.count>500)return [];
  const {m,count}=range;
  return Array.from({length:count},(_,i)=>m[1]+String(+m[2]+i).padStart(m[2].length,'0'));
}
function availableCartons(l){
  const all=cartonRange(l.mark);
  if(!all.length || (l.cartons!=null && all.length!==l.cartons))return [];
  const used=new Set();
  for(const e of l.exits){
    if(!e.picked?.length)return [];
    for(const n of e.picked)used.add(n);
  }
  return all.filter(n=>!used.has(n));
}
function selectionCode(all,chosen){
  return all.map((n,i)=>chosen.includes(n)?i:null).filter(i=>i!==null)
    .reduce((runs,i)=>{
      const last=runs.at(-1);
      if(last&&last[1]+1===i)last[1]=i;
      else runs.push([i,i]);
      return runs;
    },[]).map(([a,b])=>a===b?String(a):a+'-'+b).join(',');
}
function decodeCartons(all,code){
  if(!code)return [];
  const runs=code.split(',').map(r=>r.split('-').map(Number));
  return all.filter((_,i)=>runs.some(([a,b=a])=>i>=a&&i<=b));
}
// PCS and CBM can have different exceptions. Never infer a standard from a tie.
function cartonMetric(items,key,preferred){
  const counts=new Map();
  let sum=0,missing=0;
  for(const item of items){
    const n=item[key];
    if(!Number.isSafeInteger(n)||n<=0){missing++;continue;}
    counts.set(n,(counts.get(n)||0)+1);
    sum+=n;
  }
  const values=[...counts.keys()],peak=Math.max(0,...counts.values());
  const modes=values.filter(n=>counts.get(n)===peak);
  const standard=counts.has(preferred)?preferred:
    modes.length===1&&(!missing||peak>1)?modes[0]:null;
  const valid=Number.isSafeInteger(sum)&&sum>0&&(key!=='qty'||sum<=999999999);
  return {values,missing,standard,total:!missing&&valid?sum:null,
    exceptions:standard==null?[]:items.filter(x=>counts.has(x[key])&&x[key]!==standard)};
}
function applyBoxVolume(entries,raw){
  const micros=cartonMicros(raw);
  for(const row of entries){
    if(!row.customVolume)row.cbm.value=micros?micros/1e6:'';
  }
}
function receiptVolume(raw,count){
  const total=cartonMicros(raw)*count;
  return Number.isSafeInteger(count)&&count>0&&Number.isSafeInteger(total)&&total>0?total/1e6:'';
}
function cartonMicros(raw){
  const value=Number(raw),units=Math.round(value*1e6);
  return Number.isSafeInteger(units)&&units>0&&units/1e6===value?units:0;
}
function cartonSum(items){
  let qty=0, micros=0;
  for(const item of items){
    if(!item || !Number.isSafeInteger(item.qty) || item.qty<1 ||
       !Number.isSafeInteger(item.micros) || item.micros<1)return null;
    qty+=item.qty;
    micros+=item.micros;
  }
  if(!qty||qty>999999999||!Number.isSafeInteger(micros))return null;
  return {qty,cbm:micros/1e6};
}
function cartonDefaults(mark,qty,volume){
  const marks=cartonRange(mark), unit=cartonPieces(qty,marks.length);
  const total=Math.round(volume*1e6);
  return marks.map((name,i)=>({name,qty:unit,micros:Math.floor(total/marks.length)+(i<total%marks.length?1:0)}));
}
function readCartons(receipt){
  const items=JSON.parse(receipt.cartonData), marks=cartonRange(receipt.mark);
  const total=Array.isArray(items)&&cartonSum(items);
  if(!total||items.length!==receipt.cartons||items.length!==marks.length||
    items.some((item,i)=>item.name!==marks[i])||total.qty!==receipt.qty||total.cbm!==receipt.cbm)
    throw Error('Check carton details for '+receipt.mark);
  return items;
}
function pickedCartons(lot,chosen){
  const available=new Set(availableCartons(lot));
  const items=lot.details.filter(item=>chosen.includes(item.name)&&available.has(item.name));
  if(!chosen.length||items.length!==chosen.length)throw Error('Check the selected carton numbers.');
  return items;
}
// Live Firestore permits eight fields and a reference of up to 120 characters.
function packReceipt(move){
  if(!move.cartonData)return move;
  const data=JSON.parse(move.ref.slice(2)),items=JSON.parse(move.cartonData);
  const base=[move.qtyStandard||cartonMetric(items,'qty').standard||items[0].qty,
    move.microsStandard||cartonMetric(items,'micros').standard||items[0].micros];
  const packed=[...base];
  items.forEach(({qty,micros},i)=>{
    if(qty!==base[0]||micros!==base[1])packed.push(i,qty,micros);
  });
  const ref='N1'+JSON.stringify([...data,packed,move.qtyStandard||0,move.microsStandard||0]);
  if(ref.length>120)return null;
  const {cartonData,qtyStandard,microsStandard,...plain}=move;
  return {...plain,ref};
}
function expandReceipt(x,packed,qtyStandard,microsStandard){
  const [qty,micros,...changes]=packed;
  const items=cartonRange(x.mark).map(name=>({name,qty,micros}));
  for(let i=0;i<changes.length;i+=3){
    const index=changes[i];
    if(!Number.isInteger(index)||!items[index])throw Error('Invalid carton number.');
    items[index].qty=changes[i+1];
    items[index].micros=changes[i+2];
  }
  x.cartonData=JSON.stringify(items);
  if(qtyStandard)x.qtyStandard=qtyStandard;
  if(microsStandard)x.microsStandard=microsStandard;
}
function saveProblem(e){
  if(e.status===401)return 'Session expired. Sign in again before retrying.';
  if(e.status===403)return 'Firebase denied this save. Check warehouse write access.';
  if(e.status===409||e.code==='FAILED_PRECONDITION'||e.message?.startsWith('Stock changed'))return 'Stock changed. Check current stock before posting.';
  if(e.status===400)return 'Firebase rejected the entry. Check the receipt details ('+(e.code||'400')+').';
  return 'Could not confirm the save. Check your connection and retry this entry.';
}
async function saveMovement(api,move,retry=false){
  const verify=async()=>{
    let history;
    try{history=await api.stockHistory();}
    catch(e){throw Error(saveProblem(e));}
    const saved=history.find(row=>row.id===move.id);
    if(saved){
      if(!Object.keys(move).every(key=>saved[key]===move[key]))throw Error('Movement ID conflict. Check History.');
      return true;
    }
    const rows=history.filter(row=>row.sku===move.sku);
    const mark=JSON.parse(move.ref.slice(2))[0];
    if(rows.some(row=>row.kind===move.kind&&row.date===move.date&&row.party.toUpperCase()===move.party.toUpperCase()&&row.ref.startsWith('N1[')&&JSON.parse(row.ref.slice(2))[0].toUpperCase()===mark.toUpperCase()))
      throw Error('This shipping mark already appears in History. Check it before posting.');
    if((stockTotals(rows).get(move.sku)?.balance||0)!==move.before)
      throw Error('Stock changed. Check current stock before posting.');
    return false;
  };
  if(retry&&await verify())return;
  try{await api.postStock(move);}
  catch(e){
    if(await verify())return;
    throw Error(saveProblem(e));
  }
}
function warehouseLots(rows,packing={}) {
  const records = rows.map(m=>{
    const x={...m,mark:m.ref, supplier:m.kind==='IN'?m.party:'',description:'',packing:'Unknown'};
    if(m.ref.startsWith('N1[')){
      const [mark,cartons,cbm,packed,value,freight,code,volumeStandard]=JSON.parse(m.ref.slice(2));
      Object.assign(x,{mark,cartons,cbm,packing:packed?'Packed':'Unpacked'});
      if(m.kind==='IN'){
        x.description=value;
        if(Array.isArray(freight))expandReceipt(x,freight,code,volumeStandard);
      }
      else Object.assign(x,{source:value,code,method:freight?'Sea freight':'Air freight'});
    } else if(m.ref.startsWith('Snapshot ')){
      const [first,item,mark]=m.ref.slice(9).split(' | ');
      x.snapshot=first.split(' ')[0];
      if(m.kind==='IN'){
        x.description=item;
        x.mark=first.slice(x.snapshot.length).trim().replace(/ (400 PCS|SL QTY).*/,'');
      }else{
        x.mark=mark;
        x.method=item+' freight';
      }
    }
    if(x.kind==='IN'&&x.cartonData)x.details=readCartons(x);
    return x;
  });
  const lots=records.filter(x=>x.kind==='IN').map(x=>({...x,left:x.qty,boxes:x.cartons,volume:x.cbm,exits:[]}));
  for(const out of records.filter(x=>x.kind==='OUT')){
    const candidates=lots.filter(l=>l.sku===out.sku);
    const l=candidates.find(l=>out.source?l.id===out.source:out.snapshot&&out.snapshot===l.snapshot)
      || (!out.source && candidates.slice().sort((a,b)=>a.date.localeCompare(b.date))[0]);
    if(!l) throw Error('Missing receipt for '+out.sku);
    Object.assign(out,{supplier:l.supplier,description:l.description,original:l.mark});
    l.left-=out.qty;
    out.picked=decodeCartons(cartonRange(l.mark),out.code);
    if(l.details){
      out.details=pickedCartons(l,out.picked);
      const exact=cartonSum(out.details);
      if(exact.qty!==out.qty||exact.cbm!==out.cbm||out.details.length!==out.cartons)
        throw Error('Check dispatched cartons for '+l.mark);
    }
    l.exits.push(out);
    if(l.left<0) throw Error('Review unmatched dispatches for '+l.sku);
    if(l.boxes!=null) l.boxes=out.cartons==null?null:l.boxes-out.cartons;
    if(l.volume!=null) l.volume=out.cbm==null?null:+(l.volume-out.cbm).toFixed(6);
  }
  // Sheet H/I describe stock after the snapshot dispatches, not original receipt totals.
  for(const l of lots){
    if(!l.snapshot || !packing[l.snapshot] || l.date!=='2026-12-26')continue;
    const [sku,pieces,boxes,volume]=packing[l.snapshot];
    const later=l.exits.filter(e=>!e.snapshot);
    if(sku!==l.sku || l.left+later.reduce((n,e)=>n+e.qty,0)!==pieces)continue;
    const receipt=records.find(e=>e.id===l.id);
    if(!l.exits.some(e=>e.snapshot)){
      receipt.cartons=boxes; receipt.cbm=volume;
    }else receipt.sheetNote=(pieces?'Snapshot balance':'Sheet reference only')+' · '+boxes+' cartons · '+volume+' m³';
    if(!pieces)continue;
    const remaining=boxes-later.reduce((n,e)=>n+e.cartons,0);
    const cbm=+(volume-later.reduce((n,e)=>n+e.cbm,0)).toFixed(6);
    if(remaining>0 && cbm>0){l.boxes=remaining;l.volume=cbm;}
  }
  return {lots,records};
}
// Allocate in millionths of a cubic metre. Round only the dispatch total.
function cartonCBM(total,boxes,count=1){
  if(!Number.isSafeInteger(boxes)||!Number.isSafeInteger(count)||count<1||count>boxes||!(total>0))return null;
  const units=Math.round(total*1e6);
  if(!Number.isSafeInteger(units))return null;
  const n=BigInt(boxes);
  return Number((BigInt(units)*BigInt(count)+n/2n)/n)/1e6;
}
function receiptPieces(fields){
  let byBox=false;
  function calculate(){
    const boxes=Number(fields.cartons.value);
    if(byBox){
      const unit=Number(fields.perBox.value);
      const total=boxes*unit;
      const valid=[boxes,unit].every(n=>Number.isSafeInteger(n)&&n>0);
      fields.qty.value=valid&&total<=999999999?total:'';
      if(valid&&total>999999999)return 'Total exceeds 999,999,999 pieces. Check the quantities.';
    }else{
      fields.perBox.value=cartonPieces(Number(fields.qty.value),boxes)??'';
    }
    if(!fields.qty.value||!boxes)return '';
    if(!fields.perBox.value)return 'Pieces do not divide evenly. Partial dispatches will require actual counts.';
    return boxes+' × '+fields.perBox.value+' = '+fields.qty.value+' pieces.';
  }
  return source=>{
    if(source==='perBox'||source==='qty')byBox=source==='perBox';
    return calculate();
  };
}
function cartonPieces(pieces,boxes,count=1){
  if(![pieces,boxes,count].every(n=>Number.isSafeInteger(n)&&n>0)||count>boxes)return null;
  if(count===boxes)return pieces;
  return pieces%boxes===0?pieces/boxes*count:null;
}
function validateDispatch(l,qty,boxes,volume,date){
  if(!l||qty>l.left||date<l.date) return 'Check the available pieces and receipt date.';
  if(l.boxes!=null && (boxes>l.boxes || (qty===l.left)!==(boxes===l.boxes))) return 'Cartons must match the remaining stock. For repacking, reconcile cartons first.';
  if(l.volume!=null && (volume>l.volume || (qty===l.left)!==(volume===l.volume))) return 'Check the remaining CBM and quantity.';
}
if(typeof module!=='undefined') module.exports={warehouseSummary,packReceipt,saveMovement,applyBoxVolume,receiptVolume,cartonMetric,cartonMicros,cartonDefaults,cartonSum,pickedCartons,receiptPieces,shippingRange,warehouseSupplierNames,cartonPieces,cartonCBM,stockTotals,checkMovement,warehouseLots,validateDispatch,cartonRange,availableCartons,selectionCode,decodeCartons};

function warehouseSupplierNames(...sources) {
  const names = new Map();
  for (const source of sources) {
    for (const raw of source) {
      if (typeof raw !== 'string') continue;
      const name = raw.trim();
      const key = name.toLowerCase().replace(/\s+/g, ' ');
      if (name && name.length <= 120 && !names.has(key)) names.set(key, name);
    }
  }
  return [...names.values()].sort((a,b) => a.localeCompare(b, undefined, {numeric:true}));
}

function warehouseSummary(lots){
  const active=lots.filter(l=>l.left>0);
  function sum(key,scale){
    let total=0;
    for(const lot of active){
      const value=lot[key],units=Math.round(value*scale);
      if(!Number.isFinite(value)||units<=0||units/scale!==value||!Number.isSafeInteger(total+units))return null;
      total+=units;
    }
    return total/scale;
  }
  return {cartons:sum('boxes',1),cbm:sum('volume',1e6)};
}

let stockSummaryRequest=0;
async function refreshWarehouseSummary(){
  const card=document.getElementById('whSummary');
  if(!card)return;
  const request=++stockSummaryRequest;
  const cartons=card.querySelector('[data-ctns]'),volume=card.querySelector('[data-cbm]');
  const status=card.querySelector('small'),refresh=card.querySelector('button');
  refresh.onclick=refreshWarehouseSummary;
  refresh.disabled=true;
  cartons.textContent=volume.textContent='—';
  status.textContent='Checking stock…';
  try{
    if(!Workspace.connected)throw Error();
    const [history,packing]=await Promise.all([Workspace.stockHistory(),Workspace.stockPacking()]);
    if(request!==stockSummaryRequest)return;
    const {lots}=warehouseLots(history,packing);
    const totals=warehouseSummary(lots);
    const format=(n,digits)=>n==null?'Incomplete':n.toLocaleString('en-US',{minimumFractionDigits:digits,maximumFractionDigits:6});
    cartons.textContent=format(totals.cartons,0);
    volume.textContent=format(totals.cbm,3);
    status.textContent=totals.cartons==null||totals.cbm==null?'Missing carton data · Check stock':'On hand · Updated '+new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
  }catch{
    if(request===stockSummaryRequest)status.textContent=Workspace.connected?'Stock unavailable · Retry':'Offline · Reconnect to refresh';
  }finally{
    if(request===stockSummaryRequest)refresh.disabled=false;
  }
}
if(typeof document!=='undefined')document.addEventListener('visibilitychange',()=>{
  if(!document.hidden&&document.querySelector('#workspaceApp:not([hidden]) .overview-dashboard'))refreshWarehouseSummary();
});

async function showNansha(message=''){
  highlightNavigation('stock');
  $('recordTitle').textContent='Nansha warehouse';
  $('recordMeta').textContent='Inventory and dispatches · China local dates';
  $('screen').innerHTML=`<section id="wh"><style>
  #wh{min-width:0;color:#24242a;font-size:14px}
  #whSuppliers{position:absolute;top:100%;left:0;right:0;z-index:10;max-height:220px;overflow:auto;background:white;color:#26262b;border:1px solid #ccc;border-radius:9px;box-shadow:0 6px 18px #0002;font-size:14px;padding:5px;overflow-wrap:anywhere}
  #whSuppliers [role=option]{cursor:pointer;padding:11px;border-radius:6px}
  #whSuppliers [role=option]:hover,#whSuppliers [aria-selected=true]{background:#ffe9ef;color:#a10024}
  #wh .unitSummary small{display:block;font-size:12px;color:#8a3600;line-height:1.45;margin-top:4px;overflow-wrap:anywhere}
  #wh .unitSummary select{font-size:12px;margin-top:4px;width:100%;min-height:32px;padding:5px}
  #wh .unitSummary [hidden]{display:none}
  #wh .fields{align-items:start}
  #wh .whLine{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) minmax(0,1.25fr);gap:8px;align-items:center;padding:5px 0;overflow-wrap:anywhere}
  #wh .whLine input{width:100%;min-width:0}
  #wh #whDifferent{margin-top:12px;color:#ab0026}
  #wh #whDifferent[hidden]{display:none}
  #wh .box{background:white;border:1px solid #dedee4;border-radius:15px;padding:clamp(12px,2vw,24px);margin:14px 0;min-width:0}
  #wh .bar{display:flex;gap:9px;align-items:center;flex-wrap:wrap}
  #wh .stats,#wh .fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(185px,100%),1fr));gap:12px}
  #wh .stats div{padding:16px;background:#fff;border:1px solid #dddfe6;border-radius:13px}
  #wh .stats div:first-child{background:#23242b;color:white}
  #wh .stats b{display:block;font-size:26px;margin-top:5px;font-variant-numeric:tabular-nums}
  #wh button{border:1px solid #d7d9df;background:white;border-radius:9px;padding:11px 15px;color:#333;font-weight:650;cursor:pointer}
  #wh button[aria-pressed=true],#wh button.save{background:#b90029;color:white;border-color:#b90029}
  #wh button:disabled{opacity:.55}
  #wh label{display:grid;gap:6px;font-size:13px;font-weight:600;min-width:0}
  #wh input,#wh select{width:100%;min-width:0;padding:11px;border:1px solid #cdd1d9;border-radius:8px;background:white;color:#21242a;font:inherit}
  #wh h2{margin:0 0 15px;font-size:19px}
  #wh small{display:block;color:#606979;font-size:12px;margin-top:5px;line-height:1.4}
  #wh .scroll{overflow:auto;max-height:65vh;margin-top:14px}
  #wh table{width:100%;border-collapse:separate;border-spacing:0;text-align:left;font-size:13px}
  #wh th,#wh td{padding:12px 10px;border-bottom:1px solid #e8e9ed;min-width:85px;vertical-align:middle}
  #wh th{position:sticky;top:0;background:#f1f3f6;z-index:1}
  #wh td:first-child,#wh td:nth-child(2){min-width:145px;overflow-wrap:anywhere}
  #wh tr:hover td{background:#fafafa}
  #wh .num{font-weight:bold;font-size:16px;color:#12654e}
  #wh .hint{background:#f3f6fa;padding:13px;border-radius:9px;margin:14px 0;line-height:1.6}
  #wh [role=alert]{color:#ae0026;margin:12px 0}
  #wh .wide{grid-column:1/-1}
  #wh .send{padding:7px 10px;color:#b90029;white-space:nowrap}
  </style><button type="button" id="whBack">← Back</button><div class="bar" id="whTabs"></div><div id="whBody" class="box">Loading inventory…</div></section>`;
  const root=$('wh'),body=$('whBody'),tabs=$('whTabs');
  const refresh=document.createElement('button');
  const trail=[];
  let selectedTab, selectedSource;
  $('whBack').onclick=()=>{
    if (!root.isConnected || refresh.disabled) return;
    if (body.dataset.changed && !confirm('Discard the unsaved warehouse entry and go back?')) return;
    const last=trail.pop();
    if (!last) return goBack();
    view(last.tab,last.source,true);
    if ($('whFind')) {
      $('whFind').value=last.query;
      $('whFilter').value=last.filter;
      $('whFind').oninput();
    }
    window.scrollTo({top:last.top,behavior:'instant'});
  };
  refresh.textContent='Refresh'; refresh.onclick=()=>showNansha();tabs.append(refresh);
  let rows,lots,records;
  try {const [history,packing]=await Promise.all([Workspace.stockHistory(),Workspace.stockPacking()]);rows=history;({lots,records}=warehouseLots(rows,packing));}
  catch(e){body.textContent='Unable to load inventory. '+e.message;return;}
  if(!root.isConnected)return;
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
  const totals=stockTotals(rows), active=lots.filter(l=>l.left).sort((a,b)=>a.sku.localeCompare(b.sku));
  const fmt=n=>n==null?'—':n.toLocaleString('en-US',{maximumFractionDigits:6});
  const sum=(a,k)=>fmt(a.reduce((s,l)=>s+l[k],0));
  const product=l=>`<b>${esc(l.sku)}</b><small>${esc(l.description)}</small>`;
  const mark=l=>{
    const label=esc(l.mark||'Not recorded');
    if(!l.details)return label;
    const remaining=l.exits?new Set(availableCartons(l)):null;
    const items=remaining?l.details.filter(item=>remaining.has(item.name)):l.details;
    return label+'<details><summary>Carton details</summary>'+items.map(item=>'<small>'+esc(item.name)+' · '+fmt(item.qty)+' pcs · '+fmt(item.micros/1e6)+' m³</small>').join('')+'</details>';
  };
  const table=(names,lines)=>lines.length?`<div class="scroll"><table><thead><tr>${names.map(n=>'<th>'+n+'</th>').join('')}</tr></thead><tbody>${lines.map(c=>'<tr>'+c.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')}</tbody></table></div>`:'<p>No matching records.</p>';
  const search=l=>[l.sku,l.description,l.supplier,l.mark,l.ref,l.party,l.method,l.original,...(l.picked||[]),...cartonRange(l.mark),l.packing,...(l.exits||[]).map(e=>e.mark)].join(' ').toUpperCase();
  const names=['Current stock','Stock IN','Stock OUT','History'];
  let busy=false;
  function view(i,source,returning=false){
    if(busy)return;
    delete body.dataset.changed;
    if(!returning && selectedTab!==undefined && i!==selectedTab){
      trail.push({tab:selectedTab,source:selectedSource,top:window.scrollY,query:$('whFind')?.value,filter:$('whFilter')?.value});
    }
    selectedTab=i;
    selectedSource=source;
    tabs.innerHTML=names.map((n,j)=>`<button aria-pressed="${i===j}">${n}</button>`).join('');
    [...tabs.children].forEach((b,j)=>b.onclick=()=>view(j));
    tabs.append(refresh);
    if(i===1||i===2)return entry(i===2,source);
    const history=i===3;
    body.innerHTML=`<h2>${history?'Movement history':'Available stock'}</h2>
    <div class="bar"><label style="flex:1 1 250px">Search<input id="whFind" placeholder="SKU, description, supplier or shipping mark"></label>
    <label>Show<select id="whFilter">${(history?['All movements','IN','OUT','Sri Lanka','UAE','Air freight','Sea freight']:['All packing statuses','Packed','Unpacked','Unknown']).map(x=>'<option>'+x+'</option>').join('')}</select></label></div>
    <div id="whResults"></div><small>— means unrecorded. Opening snapshot dates are not shipment dates. Receipt marks identify the original lot. Check dispatch marks before picking individual cartons.</small>`;
    const draw=()=>{
      const q=$('whFind').value.trim().toUpperCase(),f=$('whFilter');
      const list=(history?records:active).filter(l=>search(l).includes(q)&&(!f.selectedIndex||(history?[l.kind,l.party,l.method]:[l.packing]).includes(f.value)));
      const results=$('whResults');
      if(history){
        list.sort((a,b)=>b.date.localeCompare(a.date));
        const sent=list.filter(m=>m.kind==='OUT');
        results.innerHTML='<div class="hint">IN '+sum(list.filter(m=>m.kind==='IN'),'qty')+' pcs · OUT '+sum(sent,'qty')+' pcs · Sri Lanka '+sum(sent.filter(m=>m.party==='Sri Lanka'),'qty')+' · UAE '+sum(sent.filter(m=>m.party==='UAE'),'qty')+'</div>'+table(['Product','Supplier','Date','Type','Shipping mark','Cartons','Pieces','CBM','Packing','Destination / freight'],list.map(l=>[product(l),esc(l.supplier),esc(l.date)+(l.snapshot?'<small>Snapshot '+esc(l.snapshot)+'</small>':''),l.kind,mark(l)+(l.original?'<small>From '+esc(l.picked?.length?l.picked.join(", "):l.original)+'</small>':'')+(l.snapshot?'<small>'+esc(l.ref)+'</small>'+(l.sheetNote?'<small>'+esc(l.sheetNote)+'</small>':''):''),fmt(l.cartons),fmt(l.qty),fmt(l.cbm),esc(l.packing),l.kind==='OUT'?esc(l.party)+'<small>'+esc(l.method)+'</small>':'—']));
        return;
      }
      results.innerHTML='<div class="stats" style="margin-top:16px">'+[['Pieces on hand',sum(list,'left')],['Products',new Set(list.map(l=>l.sku)).size],['Cartons',list.every(l=>l.boxes!=null)?sum(list,'boxes'):'Incomplete'],['CBM (m³)',list.every(l=>l.volume!=null)?sum(list,'volume'):'Incomplete']].map(([k,v])=>'<div>'+k+'<b>'+v+'</b></div>').join('')+'</div>'+
      table(['Product','Supplier','Receipt mark','Pieces left','Cartons','CBM','Packing','Action'],list.map(l=>[product(l),esc(l.supplier),mark(l)+'<small>'+esc(l.date)+'</small>'+(l.exits.length?'<details><summary>Sent '+fmt(l.qty-l.left)+'</summary>'+l.exits.map(e=>'<small>'+mark(e)+(e.picked?.length?' (boxes '+esc(e.picked.join(', '))+')':'')+' · '+fmt(e.qty)+'</small>').join('')+'</details>':''),'<span class="num">'+fmt(l.left)+'</span>'+(l.boxes&&!l.details?'<small>'+(cartonPieces(l.left,l.boxes)==null?'Uneven pack':fmt(cartonPieces(l.left,l.boxes))+' / box')+'</small>':''),fmt(l.boxes),fmt(l.volume)+(l.boxes&&l.volume&&!l.details?'<small>'+fmt(cartonCBM(l.volume,l.boxes))+' / box</small>':''),esc(l.packing),'<button class="send">Send out</button>']));
      results.querySelectorAll('.send').forEach((b,j)=>b.onclick=()=>view(2,list[j]));
    };
    $('whFind').oninput=draw;$('whFilter').onchange=draw;draw();
  }
  function entry(out,source){
    body.oninput=event=>{if(event.target.closest('form')) body.dataset.changed='true';};
    const choice=(label,name,options)=>'<label>'+label+'<select required name="'+name+'"><option value="">Choose…</option>'+options.map(o=>'<option>'+esc(o)+'</option>').join('')+'</select></label>';
    const field=(label,name,attrs='')=>'<label>'+label+'<input required name="'+name+'" '+attrs+'></label>';
    const whole='type="number" min="1" step="1" max="999999999"';
    body.innerHTML=`<h2>${out?'Dispatch stock':'Receive stock'}</h2><form>
    ${out?'<label>Choose a receipt · SKU / supplier / shipping mark / available pieces<select name="lot" required><option value="">Choose stock…</option>'+active.map((l,j)=>'<option value="'+j+'">'+esc([l.sku,l.supplier,l.mark||'No mark',fmt(l.left)+' pcs',l.date].join(' · '))+'</option>').join('')+'</select></label><div id="whSource" class="hint"></div><div id="whPick"></div>':''}
    <div class="fields">
    ${field('Date in China','date','type="date" max="'+today+'" value="'+today+'"')}
    ${out?choice('Destination','party',['Sri Lanka','UAE'])+choice('Shipping method','method',['Air freight','Sea freight']):
      field('Product code / SKU','sku','maxlength="80" list="whCodes" placeholder="Model-colour"')+'<div style="position:relative;min-width:0">'+field('Supplier','party','maxlength="120" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="whSuppliers" autocomplete="off" placeholder="Search suppliers"')+'<div id="whSuppliers" role="listbox" aria-label="Matching suppliers" hidden></div></div>'+field('Product description','description','maxlength="60"')}
    ${field(out?'Dispatch shipping mark':'Shipping mark','mark','maxlength="48"')}
    ${field('Number of cartons','cartons',whole)}
    <div class="unitSummary"><label>Pieces per box<input name="perBox" ${out?'readonly':whole} placeholder="—" aria-describedby="qtyNote"></label><small id="qtyNote" hidden></small><select id="qtyStandard" aria-label="Standard PCS per box" hidden></select></div>
    ${field(out?'Quantity dispatched (pieces)':'Number of pieces','qty',whole)}
    <div class="unitSummary"><label>CBM per box (m³)<input name="boxVolume" ${out?'readonly':'type="number" inputmode="decimal" min="0.000001" step="0.000001"'} placeholder="—" aria-describedby="microsNote"></label><small id="microsNote" hidden></small><select id="microsStandard" aria-label="Standard CBM per box" hidden></select></div>
    ${field('Total CBM (m³)','volume','type="number" min="0.000001" step="0.000001" placeholder="0.000000"')}
    ${choice('Packing status','packing',['Packed','Unpacked'])}
    </div>${out?'':'<button type="button" id="whDifferent" hidden aria-controls="whRows" aria-expanded="false">Enter PCS and CBM by carton</button><div id="whRows"></div>'}<div id="whPieces" aria-live="polite" style="margin-top:12px"></div><div class="hint" id="whRate" aria-live="polite"></div><datalist id="whCodes">${[...totals.keys()].map(s=>'<option value="'+esc(s)+'"></option>').join('')}</datalist>
    <div role="alert"></div><button class="save">Review ${out?'dispatch':'receipt'}</button></form>`;
    const form=body.querySelector('form'),fields=form.elements,error=form.querySelector('[role=alert]');
    if (!out) {
      const input = fields.party, list = form.querySelector('#whSuppliers');
      const saved = state.records.map(record => record.supplier);
      const received = lots.map(lot => lot.supplier);
      let names = warehouseSupplierNames(saved, received), loading = true, index = -1;
      const close = () => {
        index = -1;
        list.hidden = true;
        input.setAttribute('aria-expanded','false');
        input.removeAttribute('aria-activedescendant');
      };
      function choose(item) {
        input.value = item.textContent;
        input.dispatchEvent(new Event('input',{bubbles:true}));
        close();
      }
      function draw() {
        close();
        const words = input.value.toLowerCase().trim().split(/\s+/);
        const matches = names.filter(name => words.every(word => name.toLowerCase().includes(word)));
        list.replaceChildren();
        for (const name of matches) {
          const item = document.createElement('div');
          item.id = 'whChoice' + list.children.length;
          item.setAttribute('role','option');
          item.textContent = name;
          item.onclick = () => choose(item);
          list.append(item);
        }
        if (!matches.length) list.textContent = loading ? 'Loading suppliers…' : 'No match. You can enter a new supplier.';
        list.hidden = false;
        input.setAttribute('aria-expanded','true');
      }
      list.onmousedown = e => e.preventDefault();
      input.onfocus = input.onclick = input.oninput = draw;
      input.onblur = close;
      input.onkeydown = e => {
        if (e.isComposing) return;
        if (e.key === 'Escape') return close();
        if (e.key === 'Enter' && !list.hidden) {
          e.preventDefault();
          if (index >= 0) choose(list.children[index]);
          else if (list.children.length === 1) choose(list.firstElementChild);
          else close();
          return;
        }
        if (!['ArrowUp','ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        if (list.hidden) draw();
        const n = list.children.length;
        if (!n) return;
        list.children[index]?.removeAttribute('aria-selected');
        index = e.key === 'ArrowDown' ? (index+1)%n : index <= 0 ? n-1 : index-1;
        const item = list.children[index];
        item.setAttribute('aria-selected','true');
        input.setAttribute('aria-activedescendant',item.id);
        item.scrollIntoView({block:'nearest'});
      };
      void Workspace.supplierChoices().catch(() => []).then(choices => {
        if (!form.isConnected) return;
        loading = false;
        names = warehouseSupplierNames(choices, saved, received);
        if (!list.hidden) draw();
      });
    }
    const selected=()=>out&&fields.lot.value!==''?active[Number(fields.lot.value)]:null;
    const rate=$('whRate');
    let individual=false, entries=[];
    let byVolume=false;
    const breakdown=()=>entries.map(({name,pcs,cbm})=>({name,qty:Number(pcs.value),micros:cartonMicros(cbm.value)}));
    function metricView(items,key,source){
      const pcs=key==='qty',unit=pcs?' pcs':' m³';
      const field=pcs?fields.perBox:fields.boxVolume;
      const note=$(key+'Note'),picker=$(key+'Standard');
      const display=n=>fmt(pcs?n:n/1e6);
      const typed=!pcs&&individual&&byVolume;
      const preferred=typed?cartonMicros(field.value):Number(picker.value);
      const metric=cartonMetric(source?.details||items,key,source?.[key+'Standard']||preferred);
      const {values,missing,standard,exceptions}=metric;
      const manual=preferred;
      picker.hidden=!individual||values.length<2;
      if(!picker.hidden){
        picker.replaceChildren(new Option('Auto · most frequent',''),...values.map(n=>new Option('Standard · '+display(n)+unit,String(n))));
      }
      picker.value=values.includes(manual)?String(manual):'';
      if(!typed||document.activeElement!==field)field.value=standard==null?'':pcs?standard:standard/1e6;
      const included=source?new Set(items.map(x=>x.name)):null;
      const notes=exceptions.filter(x=>!included||included.has(x.name))
        .map(x=>x.name+' · '+display(x[key])+unit);
      if(!missing&&values.length>1&&standard==null)notes.unshift(individual?'No single standard. Choose a value below.':'No single standard.');
      if(missing)notes.push(missing+' carton(s) awaiting '+(pcs?'PCS':'CBM'));
      note.textContent=notes.join(' • ');
      note.hidden=!notes.length;
      return metric.total;
    }
    function recalcDetails(){
      const items=breakdown();
      const qty=metricView(items,'qty'),volume=metricView(items,'micros');
      fields.qty.value=qty??'';
      fields.volume.value=volume==null?'':volume/1e6;
      $('whPieces').textContent=qty?fmt(qty)+' pcs across '+entries.length+' cartons':'Check whole PCS for every carton (maximum total 999,999,999).';
      rate.textContent=volume?'Total CBM: '+fmt(volume/1e6)+' m³':'Enter positive CBM for every carton, up to six decimal places.';
      return cartonSum(items);
    }
    $('qtyStandard').onchange=recalcDetails;
    $('microsStandard').onchange=()=>{
      byVolume=false;
      recalcDetails();
    };
    if(!out){
      const toggle=$('whDifferent'), panel=$('whRows');
      toggle.onclick=()=>{
        if(individual && !confirm('Remove individual carton values and return to standard packing?'))return;
        individual=!individual;
        toggle.textContent=individual?'Return to standard packing':'Enter PCS and CBM by carton';
        toggle.setAttribute('aria-expanded',String(individual));
        panel.replaceChildren();
        fields.mark.readOnly=fields.perBox.readOnly=fields.qty.readOnly=fields.volume.readOnly=individual;
        if(!individual){
          entries=[];
          byVolume=false;
          fields.boxVolume.value='';
          for(const key of ['qty','micros']){
            $(key+'Note').hidden=$(key+'Standard').hidden=true;
            $(key+'Standard').replaceChildren();
          }
          fields.perBox.value=fields.qty.value=fields.volume.value='';
          updatePieces();updateVolume();return;
        }
        fields.perBox.value='';
        const defaults=cartonDefaults(fields.mark.value,+fields.qty.value,+fields.volume.value);
        panel.innerHTML='<p>Enter CBM per box above, then change any carton that differs. Individually edited CBM values are preserved.</p><div class="whLine"><b>Carton</b><b>PCS</b><b>CBM (m³)</b></div>';
        entries=defaults.map(({name,qty,micros})=>{
          const row=document.createElement('div');
          row.className='whLine';
          row.innerHTML='<strong>'+esc(name)+'</strong><input required '+whole+' aria-label="'+esc(name)+' PCS"><input required type="number" min="0.000001" step="0.000001" aria-label="'+esc(name)+' CBM">';
          const [pcs,cbm]=row.querySelectorAll('input');
          pcs.value=qty??'';
          cbm.value=micros?micros/1e6:'';
          panel.append(row);
          const entry={name,pcs,cbm,customVolume:false};
          cbm.oninput=()=>{entry.customVolume=cbm.value!=='';};
          return entry;
        });
        panel.oninput=recalcDetails;
        recalcDetails();
      };
    }
    function updateVolume(){
      if(individual){recalcDetails();return;}
      if(out&&selected()?.details){
        const picked=chosen.length?pickedCartons(selected(),chosen):[];
        metricView(picked,'micros',selected());
        const exact=cartonSum(picked);
        fields.volume.readOnly=true;
        fields.volume.value=exact?.cbm??'';
        rate.textContent=exact?'Selected cartons: '+fmt(exact.cbm)+' m³':'Choose the cartons to dispatch.';
        return;
      }
      const l=selected(), count=Number(fields.cartons.value);
      if(!out&&byVolume){
        fields.volume.value=receiptVolume(fields.boxVolume.value,count);
        rate.textContent=fields.volume.value?fmt(count)+' cartons × '+fields.boxVolume.value+' m³ = '+fields.volume.value+' m³':'Enter cartons and CBM per box.';
        return;
      }
      const total=out?l?.volume:Number(fields.volume.value),boxes=out?l?.boxes:count;
      const unit=cartonCBM(total,boxes);
      fields.boxVolume.value=unit??'';
      $('microsNote').hidden=true;
      const allocated=cartonCBM(total,boxes,count);
      if(out){
        fields.volume.readOnly=unit!=null;
        if(unit!=null)fields.volume.value=allocated??'';
      }
      rate.textContent=unit==null?(out?'Receipt volume or carton count missing. Enter actual dispatch CBM.':'Enter cartons and total CBM to see the average volume per box.'):
        fmt(total)+' m³ ÷ '+fmt(boxes)+' cartons = '+fmt(unit)+' m³ per box (average)'+
        (out&&allocated!=null?' · '+count+' selected → '+fmt(allocated)+' m³ dispatched · '+fmt(+(total-allocated).toFixed(6))+' m³ left':'');
    }
    let options=[],chosen=[];
    const calculateReceipt=out?null:receiptPieces(fields);
    function updatePieces(recalculate=true){
      if(individual)return;
      if(out&&selected()?.details){
        const items=chosen.length?pickedCartons(selected(),chosen):[];
        fields.qty.readOnly=true;
        fields.qty.value=cartonSum(items)?.qty??'';
        metricView(items,'qty',selected());
        $('whPieces').textContent=items.length?'Using recorded PCS and CBM for the selected cartons.':'';
        return;
      }
      if(!out){
        $('whPieces').textContent=calculateReceipt(recalculate);
        return;
      }
      $('qtyNote').hidden=true;
      const l=selected(),count=Number(fields.cartons.value);
      const boxes=out?(l?.boxes??(options.length||null)):count;
      const pieces=out?l?.left:Number(fields.qty.value);
      const unit=cartonPieces(pieces,boxes);
      const suggested=cartonPieces(pieces,boxes,count);
      const uneven=boxes>0&&pieces>0&&unit==null;
      fields.perBox.value=unit==null?(uneven?'Uneven packing':''):fmt(unit);
      if(out&&recalculate&&boxes){
        fields.qty.value=suggested??'';
        fields.qty.readOnly=count===boxes;
      }
      const actual=Number(fields.qty.value);
      $('whPieces').textContent=uneven?
        (out&&count===boxes?'Full quantity included.':out?'Uneven packing. Enter the actual pieces in the selected cartons.':'Pieces do not divide evenly. Partial dispatches will require actual counts.'):
        unit==null?'':out&&count&&suggested?
        (actual!==suggested?'Manual quantity. Verify the carton contents.':fmt(count)+' × '+fmt(unit)+' = '+fmt(suggested)+' pieces.')+
        (actual>0&&actual<=pieces?' Remaining after dispatch: '+fmt(pieces-actual)+' pcs.':''):
        'Assumes equal quantities in each carton.';
    }
    fields.cartons.oninput=()=>{updatePieces();updateVolume();};
    fields.qty.oninput=()=>updatePieces('qty');
    if(!out){
      fields.perBox.oninput=()=>updatePieces('perBox');
      fields.volume.oninput=()=>{byVolume=false;updateVolume();};
      fields.boxVolume.oninput=()=>{
        byVolume=true;
        if(individual)applyBoxVolume(entries,fields.boxVolume.value);
        updateVolume();
      };
      fields.boxVolume.onblur=()=>{if(individual)recalcDetails();};
      function syncCartons(){
        const range=shippingRange(fields.mark.value);
        $('whDifferent').hidden=cartonRange(fields.mark.value).length<2;
        if(range || fields.cartons.readOnly) fields.cartons.value=range?.count ?? '';
        fields.cartons.readOnly=!!range;
        fields.cartons.title=range?'Calculated from the shipping mark. Edit the range to change the carton count.':'';
        updatePieces();
        updateVolume();
      }
      fields.mark.oninput=fields.mark.onchange=syncCartons;
    }
    updateVolume();updatePieces();
    if(out){
      const update=()=>{
        const l=selected();
        $('whSource').textContent=l?[l.description,l.supplier,'Receipt mark '+(l.mark||'—'),fmt(l.left)+' pcs available',fmt(l.boxes)+' cartons',fmt(l.volume)+' m³',l.packing].join(' · '):'Select the original receipt to see available stock.';
        fields.qty.max=l?l.left:0;
        fields.qty.oninput=()=>updatePieces(false);
        fields.date.min=l?l.date:'';
        fields.cartons.value=fields.volume.value=fields.qty.value=fields.mark.value=fields.packing.value='';
        options=l?availableCartons(l):[];
        chosen=[];
        const pick=$('whPick');
        pick.innerHTML='';
        fields.cartons.readOnly=!!options.length;
        fields.qty.readOnly=false;
        updateVolume();updatePieces();
        if(!options.length)return;
        pick.innerHTML='<div class="bar"><b>Choose original boxes</b><button type="button" id="whAll">'+(l.exits.length?'Select all remaining':'Send full range')+'</button><button type="button" id="whClear">Clear</button></div><div class="bar" id="whNumbers" style="margin:12px 0"></div><p id="whSelected" aria-live="polite"></p>';
        const numbers=$('whNumbers');
        function sync(){
          const full=chosen.length===options.length;
          const all=cartonRange(l.mark);
          const code=selectionCode(all,chosen);
          const defaultMark=code?code.split(',').map(run=>{
            const [a,b]=run.split('-');
            return all[a]+(b?' - '+all[b]:'');
          }).join(', '):'';
          fields.mark.value=defaultMark.length<=48?defaultMark:'';
          fields.cartons.value=chosen.length||'';
          fields.qty.value=full?l.left:'';
          fields.qty.readOnly=full;
          updatePieces();
          fields.volume.value=full?(l.volume??''):'';
          updateVolume();
          [...numbers.children].forEach((btn,j)=>btn.setAttribute('aria-pressed',chosen.includes(options[j])));
          $('whSelected').textContent=chosen.length+' of '+options.length+' selected · '+(full?'All remaining pieces included.':'Verify the quantity before dispatch.')+' You can change the dispatch mark.';
        }
        for(const n of options){
          const btn=document.createElement('button');
          btn.type='button';
          const detail=l.details?.find(item=>item.name===n);
          btn.textContent=detail?n+' · '+fmt(detail.qty)+' pcs · '+fmt(detail.micros/1e6)+' m³':n;
          btn.onclick=()=>{chosen=options.filter(v=>v===n?!chosen.includes(v):chosen.includes(v));sync();};
          numbers.append(btn);
        }
        $('whAll').onclick=()=>{chosen=options.slice();sync();};
        $('whClear').onclick=()=>{chosen=[];sync();};
        sync();
      };
      if(source)fields.lot.value=String(active.indexOf(source));
      fields.lot.onchange=update;update();
    }
    const attempts=new Map();
    form.onsubmit=async event=>{
      event.preventDefault();
      if(busy)return;
      if(individual&&!recalcDetails()){error.textContent='Check the individual carton values.';return;}
      if(out&&selected()?.details)updatePieces();
      updateVolume();
      const x=Object.fromEntries([...new FormData(form)].map(([k,v])=>[k,v.trim()]));
      const l=selected(),sku=out?l.sku:x.sku.toUpperCase().replace(/\s*-\s*|[ /]+/g,'-');
      const qty=+x.qty,boxes=+x.cartons,volume=+x.volume;
      const data=[x.mark,boxes,volume,Number(x.packing==='Packed'),out?l.id:x.description];
      if(out)data.push(Number(x.method==='Sea freight'));
      if(out&&options.length){
        if(!chosen.length||chosen.length!==boxes){error.textContent='Choose the boxes to dispatch.';return;}
        if(chosen.length<options.length&&qty>=l.left){error.textContent='Select all remaining boxes to send the full quantity.';return;}
        data.push(selectionCode(cartonRange(l.mark),chosen));
      }
      const m={id:crypto.randomUUID(),sku,date:x.date,kind:out?'OUT':'IN',qty,party:x.party,ref:'N1'+JSON.stringify(data),before:totals.get(sku)?.balance||0};
      if(individual){
        m.cartonData=JSON.stringify(breakdown());
        for(const key of ['qtyStandard','microsStandard'])if($(key).value)m[key]=Number($(key).value);
      }
      const move=packReceipt(m);
      error.textContent= !/^[A-Z0-9][A-Z0-9._-]{0,79}$/.test(sku)?'Use letters, digits, periods, underscores or hyphens in the SKU.':
        !x.mark||!x.party||(!out&&!x.description)?'Enter all required details.':
        !(volume>0)?'Check the carton count and total CBM.':
        !move?'Carton details exceed the 120-character storage limit. Shorten the description or enter smaller shipping ranges. Nothing was submitted.':
        m.ref.length>120?'Shorten the shipping mark or description.':
        (out&&validateDispatch(l,qty,boxes,volume,x.date))||
        (records.some(r=>r.kind===m.kind&&r.sku===sku&&r.mark.toUpperCase()===x.mark.toUpperCase()&&r.party.toUpperCase()===x.party.toUpperCase()&&r.date===x.date&&(!out||r.source===l.id))?'This shipping mark already exists for this product and date. Check History.':'')||
        checkMovement(rows,m)||'';
      if(error.textContent)return;
      const summary=[m.kind+' · '+m.date+' · '+sku,out?l.description:x.description,out?l.supplier:x.party,out?'From '+(chosen.length?chosen.join(', '):l.mark||'—')+' to '+x.party+' · '+x.method:'Receipt',x.mark+' · '+x.packing,...(individual&&entries.length<=12?breakdown().map(item=>item.name+' · '+item.qty+' pcs · '+item.micros/1e6+' m³'):[]),boxes+' cartons · '+qty+' pcs · '+volume+' m³','SKU balance '+m.before+' → '+(m.before+(out?-qty:qty))+' pcs','Save permanent entry?'].join('\n');
      if(!confirm(summary))return;
      const key=JSON.stringify({...move,id:null});
      const retry=attempts.has(key);
      if(retry)move.id=attempts.get(key);
      else attempts.set(key,move.id);
      busy=true;refresh.disabled=true;
      const enabled=Array.from(fields).filter(f=>!f.disabled);
      for(const f of enabled)f.disabled=true;
      const submit=form.querySelector('.save'),caption=submit.textContent;
      submit.textContent=retry?'Checking history…':'Saving…';
      try{
        await saveMovement(Workspace,move,retry);
      }catch(cause){
        error.textContent=cause.message+' Your entries are still here.';
        return;
      }finally{
        busy=false;refresh.disabled=false;
        for(const f of enabled)f.disabled=false;
        submit.textContent=caption;
      }
      if(root.isConnected)await showNansha(m.kind+' saved · '+sku+' · '+qty+' pcs');
    };
  }
  view(0);
  if(message){const note=document.createElement('p');note.textContent=message;note.setAttribute('role','status');root.prepend(note);}
}

