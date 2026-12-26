const test=require('node:test');
const assert=require('node:assert/strict');
const source=require('node:fs').readFileSync('public/app.js','utf8');
const {fragmentRank,productFragments}=new Function('historyDetails',source.slice(source.indexOf('const historyWords ='),source.indexOf('function searchNameRank'))+';return {fragmentRank,productFragments}')([['Battery capacity',[],['spec_battery']]]);
test('search handles fragments, spacing, punctuation and reordered fields',()=>{
  for(const q of ['OMS','ms-e','e10','omse10','10 oms','ear mon','clip monster','montser clip']){
    assert.ok(Number.isFinite(fragmentRank(q,['OMS-E10','Monster Ear Clip'])),q);
  }
  assert.ok(Number.isFinite(fragmentRank('list ac10 pack',['Packing List','AC-10'])));
  assert.equal(fragmentRank('AC20',['AC10']),Infinity);
  assert.equal(fragmentRank('unrelated',['AC10']),Infinity);
});
test('search finds details, suppliers and series without combining siblings',()=>{
  const records=[{name:'OMS',supplier:'Sally',spec_battery:'500mAh',series_items:[{model:'AC10',colour:'Gold'},{model:'ZD42',colour:'Blue'}]}];
  for(const query of ['capacity ac10 battery','500 mah ally','gold oms c10','battrry ac10'])assert.equal(productFragments(query,records).length,1);
  assert.equal(productFragments('ac10 blue',records).length,0);
});
