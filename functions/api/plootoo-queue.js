const json=(x,s=200)=>new Response(JSON.stringify(x),{status:s,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
const clean=x=>String(x??'').trim();
const norm=x=>{let s=clean(x).replace(/[٠-٩]/g,d=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/\D/g,'');if(s.startsWith('00962'))s=s.slice(2);if(s.startsWith('962')&&s.length>=12)s='0'+s.slice(3);if(s.length===9&&s.startsWith('7'))s='0'+s;return s};
﻿async function moonOrders(env,orderId=0){
 const sql=`SELECT o.id,o.customer_name,o.phone,o.city,o.address,o.product_name,o.qty,o.total,o.created_at,d.selections
 FROM merchants m JOIN orders o ON o.merchant_id=m.id LEFT JOIN order_details d ON d.order_id=o.id AND d.merchant_id=m.id
 WHERE m.slug='my-ship' AND m.name='Moon' AND m.currency='JOD' AND o.currency='JOD'
 AND o.status IN ('pending','processing') AND (?1=0 OR o.id=?1) ORDER BY o.id DESC`;
 return (await env.MOON_DB.prepare(sql).bind(orderId).all()).results;
}
async function convert(r){
 let fields=[];try{fields=JSON.parse(r.selections||'[]')}catch{}
 const groups=new Map(),notes=[];
 for(const f of Array.isArray(fields)?fields:[]){
 const i=Number(f.piece)||0,label=clean(f.label),v=clean(f.value);
 if(!i){notes.push(label+': '+v);continue}
 if(!groups.has(i))groups.set(i,{index:i});
 const g=groups.get(i);
 if(/لون|color/i.test(label))g.color=v;
 else if(/وزن|weight/i.test(label)&&Number(v)>0)g.weight_kg=Number(v);
 else g.weight_text=[g.weight_text,label+' '+v].filter(Boolean).join('، ');
 }
 const d={source_id:'PL-'+r.id,source_created_at:r.created_at,name:clean(r.customer_name),phone:norm(r.phone),address:clean(r.address),city:clean(r.city),amount:Number(r.total),quantity:Number(r.qty),product:clean(r.product_name),pieces:[...groups.values()],notes:notes.join(' | ')};
 d.version=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(d))))).join('-');
 return d;
}

export async function onRequest({request,env}){
 const origin=request.headers.get('origin');if(origin&&origin!==new URL(request.url).origin)return json({error:'invalid_origin'},403);
 const token=(request.headers.get('authorization')||'').replace(/^Bearer /,'');
 const user=token&&await env.DB.prepare("SELECT u.id,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at>datetime('now') AND u.is_active=1").bind(token).first();
 if(!user||user.role!=='admin')return json({error:'admin_required'},403);
﻿ if(!['GET','POST'].includes(request.method))return json({error:'method'},405);
 await env.DB.batch([
 env.DB.prepare("CREATE TABLE IF NOT EXISTS moon_review(source_id TEXT PRIMARY KEY,state TEXT NOT NULL)"),
 env.DB.prepare("CREATE TABLE IF NOT EXISTS moon_lock(source_id TEXT PRIMARY KEY)")]);
 const b=request.method==='POST'?await request.json().catch(()=>null):{};
 const id=clean(b?.source_id);
 if(request.method==='POST'&&!/^PL-[1-9]\d*$/.test(id))return json({error:'invalid_id'},400);
 const raw=await moonOrders(env,id?Number(id.slice(3)):0);
 const review=new Map((await env.DB.prepare("SELECT source_id,state FROM moon_review").all()).results.map(x=>[x.source_id,x.state]));
 const orders=await Promise.all(raw.filter(r=>!['approved','dismissed'].includes(review.get('PL-'+r.id))).map(convert));
 for(const o of orders)o.contact_status=review.get(o.source_id)==='no_answer'?'لم يرد':'';
 const stores=(await env.DB.prepare("SELECT id,name FROM stores WHERE is_active=1").all()).results.filter(x=>/corvex|كورفكس/i.test(x.name));
 if(request.method==='GET')return json({orders,stores});
 const d=orders[0];
 if(!d||d.version!==b.version)return json({error:'تغير الطلب، حدّث القائمة'},409);
 if(['dismiss','no_answer'].includes(b.action)){
 const next=b.action==='dismiss'?'dismissed':'no_answer';
 const result=await env.DB.batch([...(next==='dismissed'?[env.DB.prepare("INSERT INTO moon_lock(source_id) VALUES(?)").bind(id)]:[]),env.DB.prepare("INSERT INTO moon_review(source_id,state) VALUES(?,?) ON CONFLICT(source_id) DO UPDATE SET state=excluded.state WHERE moon_review.state='no_answer'").bind(id,next)]);
 return json({ok:!!result.at(-1).meta.changes});
 }
 const storeId=Number(b.store_id),phone=d.phone,row={contact_status:d.contact_status};
 if(b.action!=='approve'||!stores.some(s=>s.id===storeId))return json({error:'choose_store'},400);
 if(!/^07[789]\d{7}$/.test(phone)||!d.name||!d.address||!d.product||!(d.amount>0)||!(d.quantity>0))return json({error:'تحقق من بيانات الطلب'},422);

 const canonical=x=>clean(x).normalize('NFKC').replace(/[ًٌٍَُِّْـ]/g,'').replace(/[أإآ]/g,'ا').replace(/ى/g,'ي').replace(/\s+/g,' ').trim().toLowerCase();
 const candidates=await env.DB.prepare("SELECT order_code,order_notes,raw_text,amount,created_at FROM orders WHERE store_id=? AND phone=? AND created_at>=datetime('now','-24 hours') ORDER BY id DESC LIMIT 30").bind(storeId,phone).all();
 const product=canonical(d.product), qty=Number(d.quantity)||1;
 const duplicate=(candidates.results||[]).find(o=>{
  if(Math.abs(Number(o.amount)-Number(d.amount))>0.001)return false;
  const detail=canonical([o.order_notes,o.raw_text].filter(Boolean).join(' '));
  if(!product||!detail.includes(product))return false;
  const match=detail.match(/الكمية\s*[:：]\s*(\d+)/);
  return !match||Number(match[1])===qty;
 });
 if(duplicate && !(b.confirm_duplicate===true && Number(b.confirm_existing_order_code)===Number(duplicate.order_code))){
  return json({error:'possible_duplicate',existing_order_code:duplicate.order_code,requires_confirmation:true,detail:'نفس الهاتف والمنتج والمبلغ خلال 24 ساعة. راجع الطلب السابق قبل الموافقة.'},409);
 }
 // Returning customers may place new orders. PLOOTOO source_id is the unique import key.
 const existing=await env.DB.prepare("SELECT order_code FROM orders WHERE store_id=? AND phone=? ORDER BY id DESC LIMIT 1").bind(storeId,phone).first();
 const codeRow=await env.DB.prepare('SELECT COALESCE(MAX(order_code),4400)+1 AS code FROM orders').first();
 const courier=await env.DB.prepare("SELECT id FROM couriers WHERE name='مندوب' AND is_active=1 ORDER BY id LIMIT 1").first();
 const spec=[d.product,d.color&&'اللون: '+d.color,d.size&&'المقاس: '+d.size,(d.weight_text?'الوزن/المقاس: '+d.weight_text:(d.weight_kg!=null?'الوزن: '+d.weight_kg+' كغ':null)),'الكمية: '+d.quantity].filter(Boolean).join(' | ');
 const pieceLines=(d.pieces||[]).map(p=>'القطعة '+p.index+': '+[p.color&&'اللون '+p.color,p.weight_kg!=null&&'الوزن '+p.weight_kg+' كغ',p.weight_text&&'المقاس '+p.weight_text].filter(Boolean).join(' | '));
 const notes=[row.contact_status==='لم يرد'?'حالة التواصل: لم يرد':null,spec,...pieceLines,d.notes,'PLOOTOO: '+id].filter(Boolean).join('\n');
 const insert=env.DB.prepare("INSERT INTO orders(order_code,recipient_name,phone,area,detailed_address,amount,order_notes,raw_text,cost_of_goods,created_by,store_id,courier_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").bind(Number(codeRow.code),d.name,phone,d.city,d.address,Number(d.amount),notes,notes,0,user.id,storeId,courier?.id||null);
 const update=env.DB.prepare("INSERT INTO moon_review(source_id,state) VALUES(?,'approved') ON CONFLICT(source_id) DO UPDATE SET state='approved'").bind(id);
 try{await env.DB.batch([env.DB.prepare('INSERT INTO moon_lock(source_id) VALUES(?)').bind(id),insert,update]);return json({ok:true,order_code:Number(codeRow.code),returning_customer:!!existing,previous_order_code:existing?.order_code??null})}catch(e){return json({error:'approval_failed',detail:clean(e.message).slice(0,130)},409)}
}
