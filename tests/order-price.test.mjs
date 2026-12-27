import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source = name => readFileSync(new URL('../public/'+name, import.meta.url),'utf8');
const app = source('app-v62.js');
const parserEnd = app.indexOf('\nasync function boot(){');
assert.ok(parserEnd>0);
const ctx = vm.createContext({localStorage:{getItem:()=>null},document:{querySelector:()=>null}});
vm.runInContext(app.slice(0,parserEnd),ctx);
for (const patch of ['app-v103-price-shorthand.js','app-v105-region-priority.js']) vm.runInContext(source(patch),ctx);

test('R-PRICE-1: decimal order totals are never truncated by punctuation normalization',()=>{
  for (const [line,expected] of [
    ['السعر: 21.5 دينار شامل التوصيل',21.5],
    ['15.75 دينار شامل التوصيل',15.75],
    ['١٥٫٧٥ دينار شامل التوصيل',15.75],
    ['١٥٫٧٥ د شامل التوصيل',15.75],
    ['۱۵,۷۵ د شامل التوصيل',15.75],
    ['1,234.50 دينار',1234.50],
    ['١٬٢٣٤٫٥٠ دينار',1234.50],
    ['السعر: 15.005 دينار',15.005],
    ['السعر: 15.50',15.5],
    ['21.50 JD',21.5],
    ['total: 21.50',21.5],
    ['0.00 دينار شامل التوصيل',0],
    ['15 د شامل التوصيل',15],
    ['المجموع 15 دينار',15],
  ]){
    const parsed=ctx.priceFrom(line);
    assert.notEqual(parsed,'',line);
    assert.equal(Number(parsed),expected,line);
  }
});

test('R-PRICE-1: structured Plootoo copy preserves address, amount, and both piece details',()=>{
  for(const [formatted,expected] of [['15 د.أ',15],['21.50 د.أ',21.5],['١٥٫٧٥ د.أ',15.75],['1,234.50 د.أ',1234.5]]){
    const notes='المنتج: كنزة شتوية رجالية مقلمة × 2\nالقطعة 1: الوزن: 63 | اللون: كرميدي\nالقطعة 2: الوزن: 63 | اللون: زيتي';
    const p=ctx.parseSmart('الاسم: أحمد محمد\nالرقم: 0791234567\nالعنوان: معان - حي الطور\n'+notes+'\nالإجمالي شامل التوصيل: '+formatted);
    assert.equal(p.name,'أحمد محمد');
    assert.equal(p.phone,'0791234567');
    assert.equal(p.area,'معان');
    assert.match(p.address,/حي الطور/);
    assert.equal(Number(p.amount),expected,formatted);
    assert.equal(p.notes,notes);
  }
});

test('R-PRICE-1: non-price numbers, returns, and delivery instructions retain their meaning',()=>{
  for(const line of ['القطعة 1: وزن 75.5 | اللون: أسود','الرقم: 0791234567','شارع 21.5','المقاس 42.5']) assert.equal(ctx.priceFrom(line),'',line);
  const returned=ctx.parseSmart('الاسم: أحمد محمد\n0791234567\nإربد\n15.50 دينار مرتجع');
  assert.equal(Number(returned.amount),-15.5);
  assert.match(ctx.instructionFromPriceLine('15.50 دينار شامل التوصيل اتصل قبل الوصول'),/اتصل قبل الوصول/);
});

test('R-PRICE-2: the existing matching rule works when dedicated couriers are configured',()=>{
  const start=app.indexOf('function autoCourierForText(');
  const end=app.indexOf('\nasync function newOrder(){',start);
  assert.ok(start>0&&end>start);
  // Include the small helper if present (missing in the original deployment).
  const helper=app.indexOf('function courierAreasList(');
  vm.runInContext(app.slice(helper>=0?helper:start,end),ctx);
  const couriers=[
    {id:1,name:'مندوب',is_active:1,areas:''},
    {id:2,name:'تجريبي معان',is_active:1,areas:'معان، حي الطور'},
    {id:3,name:'تجريبي إربد',is_active:1,areas:'إربد, الرمثا'},
    {id:4,name:'غير فعّال',is_active:0,areas:'معان - حي الطور'},
  ];
  assert.equal(ctx.autoCourierForText(couriers,'معان - حي الطور').id,2);
  assert.equal(ctx.autoCourierForText(couriers,'الرمثا').id,3);
  assert.equal(ctx.autoCourierForText(couriers,'العقبة').id,1);
});
