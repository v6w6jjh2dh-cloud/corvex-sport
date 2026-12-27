import test from 'node:test';
import assert from 'node:assert/strict';
import {createD1} from './_d1.mjs';
import {onRequest} from '../functions/api/plootoo-queue.js';
test('Moon queue isolated, approval once, skip fulfilled and foreign orders',async()=>{
 const {db,env}=createD1();
 db.exec(`ALTER TABLE orders ADD COLUMN store_id INTEGER;
 ALTER TABLE orders ADD COLUMN cost_of_goods REAL;
 ALTER TABLE orders ADD COLUMN courier_id INTEGER;
 CREATE TABLE stores(id INTEGER,name TEXT,is_active INTEGER);
 INSERT INTO stores VALUES(1,'Corvex-sport',1);
 CREATE TABLE couriers(id INTEGER,name TEXT,is_active INTEGER);
 INSERT INTO users(id,username,display_name,password_hash,role,is_active) VALUES(1,'admin','A','x','admin',1);
 INSERT INTO sessions(token,user_id,expires_at) VALUES('t',1,datetime('now','+1 day'));`);
 const src=createD1();
 src.db.exec(`CREATE TABLE merchants(id,slug,name,currency);
 INSERT INTO merchants VALUES(1,'my-ship','Moon','JOD'),(2,'other','Moon','JOD');
 DROP TABLE orders;
 CREATE TABLE orders(id INTEGER PRIMARY KEY,merchant_id,customer_name,phone,city,address,product_name,qty,total,currency,status,created_at);
 CREATE TABLE order_details(order_id,merchant_id,selections);
 INSERT INTO order_details VALUES(1,1,'[{"piece":1,"label":"اللون","value":"زيتي"},{"piece":2,"label":"الوزن","value":"85"}]');`);
 for(const [i,state] of ['pending','shipped','delivered','cancelled','processing','pending'].entries())
 src.db.prepare("INSERT INTO orders VALUES(?,?,'Test','+962790000000','A','Street','Shirt',2,15,'JOD',?,datetime('now'))").run(i+1,i===5?2:1,state);
 async function moonOrders(env,orderId=0){
 const sql=`SELECT o.id,o.customer_name,o.phone,o.city,o.address,o.product_name,o.qty,o.total,o.created_at,d.selections
 FROM merchants m JOIN orders o ON o.merchant_id=m.id LEFT JOIN order_details d ON d.order_id=o.id AND d.merchant_id=m.id
 WHERE m.id=1 AND m.slug='my-ship' AND m.name='Moon' AND m.currency='JOD' AND o.currency='JOD'
 AND o.status IN ('pending','processing') AND (?1=0 OR o.id=?1) ORDER BY o.id DESC`;
 return (await env.MOON_DB.prepare(sql).bind(orderId).all()).results;
}

 env.MOON_ORDERS={listMoonOrders: id=>moonOrders({MOON_DB:src.env.DB},id)};
 assert.deepEqual(await env.MOON_ORDERS.listMoonOrders(6),[]);
 assert.equal(env.MOON_DB,undefined);
 const call=async(body,key='t')=>onRequest({env,request:new Request('https://example.org/api/plootoo-queue',{headers:{authorization:'Bearer '+key},method:body?'POST':'GET',body:body&&JSON.stringify(body)})});
 assert.equal((await call(null,'bad')).status,403);
 let q=await (await call()).json();assert.equal(q.orders.length,2);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM orders').get().n,0);
 const one=q.orders.find(x=>x.pieces.length===2);assert.equal(one.pieces[0].color,'زيتي');
 const b={source_id:one.source_id,store_id:1,version:one.version};
 assert.equal((await call({...b,action:'no_answer'})).status,200);
 const a={...b,action:'approve'};
 assert.equal((await call(a)).status,200);assert.notEqual((await call(a)).status,200);
 const saved=db.prepare('SELECT * FROM orders').all();assert.equal(saved.length,1);assert.equal(saved[0].phone,'0790000000');assert.match(saved[0].order_notes,/85/);
 const other=(await (await call()).json()).orders[0];
 assert.equal((await call({...other,action:'approve',store_id:1})).status,409);
 assert.equal((await call({...other,action:'dismiss'})).status,200);
 assert.equal((await (await call()).json()).orders.length,0);
});