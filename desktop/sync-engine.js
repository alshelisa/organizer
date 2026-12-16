/* Private record synchronization: persistent write-ahead outbox + cursor, opaque encrypted wire. */
(function(g){
'use strict';
const c=g.OrganizerVaultCrypto, enc=new TextEncoder(), dec=new TextDecoder('utf-8',{fatal:true});
const id=x=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x)&&x.length===36;
const fail=(x='INVALID_SYNC_STATE')=>{throw Error(x);};
const clone=structuredClone;
function canon(x){
 if(x===null||typeof x==='boolean'||typeof x==='string'||typeof x==='number'&&Number.isFinite(x))return JSON.stringify(x);
 if(Array.isArray(x))return '['+x.map(canon).join(',')+']';
 if(x&&typeof x==='object')return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canon(x[k])).join(',')+'}';
 return fail('INVALID_PAYLOAD');
}
const kinds=new Set(['passwords','notes','tasks','folders','logs','attachment','chunk','meta']);
function validate(p){
 if(!p||p.v!==1||!kinds.has(p.kind)||typeof p.deleted!=='boolean'||!Object.hasOwn(p,'value')||p.deleted&&p.value!==null||!p.deleted&&(!p.value||typeof p.value!=='object'||Array.isArray(p.value)))fail('INVALID_PAYLOAD');
 if(p.conflictOf!==undefined&&!id(p.conflictOf))fail('INVALID_PAYLOAD');
 const keys=Object.keys(p);if(keys.some(k=>!['v','kind','deleted','value','conflictOf'].includes(k)))fail('INVALID_PAYLOAD');
 const bytes=enc.encode(canon(p));if(bytes.length>c.MAX_PLAINTEXT_BYTES)fail('RECORD_TOO_LARGE');return bytes;
}
async function stableId(...parts){
 const bytes=new Uint8Array(await g.crypto.subtle.digest('SHA-256',enc.encode(parts.join('\n'))));
 bytes[6]=(bytes[6]&15)|80;bytes[8]=(bytes[8]&63)|128;
 const h=Array.from(bytes.subarray(0,16),x=>x.toString(16).padStart(2,'0')).join('');
 return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);
}
const digest=async p=>Array.from(new Uint8Array(await g.crypto.subtle.digest('SHA-256',enc.encode(canon(p)))),x=>x.toString(16).padStart(2,'0')).join('');
const equal=(a,b)=>a===undefined||b===undefined?a===b:canon(a)===canon(b);
const empty=(owner,keyId)=>({v:1,owner,keyId,cursor:0,records:{},bindings:{}});
class Replica{
 constructor({owner,keyId,key,store,transport,current=()=>true}){
  if(!id(owner)||!id(keyId)||!(key instanceof Uint8Array)||key.length!==32)fail();
  this.owner=owner;this.keyId=keyId;this.key=key.slice();this.store=store;this.transport=transport;this.current=current;this.chain=Promise.resolve();this.closed=false;
 }
 guard(){if(this.closed||!this.current())fail('SESSION_CHANGED');}
 close(){this.closed=true;this.key.fill(0);}
 serial(fn){const next=this.chain.then(async()=>{this.guard();return fn();});this.chain=next.catch(()=>{});return next;}
 async read(){this.guard();let s=await this.store.read();this.guard();if(s===null||s===undefined)return empty(this.owner,this.keyId);
  if(s.v!==1||s.owner!==this.owner||s.keyId!==this.keyId||!Number.isSafeInteger(s.cursor)||s.cursor<0||!s.records||typeof s.records!=='object'||!s.bindings||typeof s.bindings!=='object')fail();
  return clone(s);
 }
 async save(s){this.guard();await this.store.write(clone(s),()=>!this.closed&&this.current());this.guard();}
 // Local change is stored before any call to server. Stable ID supplied by binding.
 queue(recordId,payload){return this.serial(async()=>{
  if(!id(recordId))fail();validate(payload);const s=await this.read();const r=s.records[recordId]??={rev:0,seq:0};
  if(equal(r.desired??r.base,payload))return false;
  if(equal(r.base,payload)&&!r.pending)delete r.desired;else r.desired=clone(payload);
  await this.save(s);return true;
 });}
 // Initial mapping or re-scan: rows absent after a *complete* scan may become tombstones.
 // Bindings are device-local, mapping native row keys to sync IDs; never infer from a partial scan.
 reconcile(device,entries,{complete=false}={}){return this.serial(async()=>{
  if(!id(device)||!Array.isArray(entries))fail();const s=await this.read(),seen=new Set();let changes=0;
  for(const item of entries){
   this.guard();
   if(!item||typeof item.local!=='string'||item.local.length>200||seen.has(item.local))fail();
   seen.add(item.local);validate(item.payload);
   const bindKey=device+'|'+item.local;
   let binding=s.bindings[bindKey];
   if(!binding){const recordId=await stableId('myorganizer/v1/local',this.owner,device,item.local);binding=s.bindings[bindKey]={id:recordId,lastHash:null,kind:item.payload.kind,deleted:false};}
   if(!id(binding.id))fail();
   const lastHash=await digest(item.payload);if(binding.lastHash===lastHash)continue;
   const r=s.records[binding.id]??={rev:0,seq:0};
   if(!equal(r.desired??r.base,item.payload)){r.desired=clone(item.payload);changes++;}
   binding.lastHash=lastHash;binding.kind=item.payload.kind;binding.deleted=item.payload.deleted;
  }
  if(complete)for(const [k,b] of Object.entries(s.bindings)){
   if(!k.startsWith(device+'|')||seen.has(k.slice(device.length+1))||!b.lastHash||b.deleted||['attachment','chunk'].includes(b.kind))continue;
   const payload={v:1,kind:b.kind,deleted:true,value:null};const r=s.records[b.id]??={rev:0,seq:0};
   if(!equal(r.desired??r.base,payload)){r.desired=payload;changes++;}b.lastHash=await digest(payload);b.deleted=true;
  }
  await this.save(s);return changes;
 });}
 async decrypt(e){
  this.guard();if(!e||e.ownerId!==this.owner||e.keyId!==this.keyId||!id(e.recordId)||!id(e.mutationId)||!Number.isSafeInteger(e.revision)||e.revision<1)fail('INVALID_ENVELOPE');
  const identity=Object.fromEntries(['ownerId','keyId','recordId','revision','mutationId'].map(k=>[k,e[k]]));
  const bytes=await c.decryptRecord(this.key,identity,e);
  try{this.guard();const p=JSON.parse(dec.decode(bytes));validate(p);return p;}finally{bytes.fill(0);}
 }
 async conflict(s,id,r,payload,tag){
  if(!payload||payload.deleted)return; // deletion loses to simultaneous edit; no silent destruction
  const copyId=await stableId('myorganizer/v1/conflict',this.owner,id,tag);
  const copy={...clone(payload),conflictOf:id};
  const existing=s.records[copyId];
  if(!existing)s.records[copyId]={rev:0,seq:0,desired:copy};
  else if(!equal(existing.desired??existing.base,copy))fail('CONFLICT_ID_COLLISION');
 }
 async remote(s,item){
  const {seq,envelope:e}=item;
  if(!Number.isSafeInteger(seq)||seq<1)fail();
  const p=await this.decrypt(e),rid=e.recordId;
  const r=s.records[rid]??={rev:0,seq:0};
  if(e.revision<r.rev){if(seq>r.seq)fail('REVISION_ROLLBACK');return;}
  if(e.revision===r.rev){if(seq!==r.seq||!equal(r.base,p))fail('REVISION_MISMATCH');return;}
  if(seq<=r.seq)fail('REVISION_ROLLBACK');
  const desired=r.desired??r.pending?.payload;
  if(desired&&!equal(desired,p)){
   // If conflicting tombstone vs edit, preserve the edited value in a conflict record.
   // Local edit vs remote delete => local edit copy; local delete vs remote edit => remote edit remains.
   const tag=r.pending?.envelope.mutationId??await stableId('myorganizer/v1/dirty',rid,canon(desired),String(r.rev));
   await this.conflict(s,rid,r,desired,tag);
  }
  r.base=p;r.rev=e.revision;r.seq=seq;delete r.pending;delete r.desired;
 }
 cycle(){return this.serial(async()=>{
  let s=await this.read(),sent=0,received=0,conflicts=0;
  // Order: chunks, attachment manifests, folders, records, logs. A pending chunk write is retried exactly.
  const priority={chunk:0,attachment:1,folders:2,passwords:3,notes:3,tasks:3,logs:4,meta:5};
  const ready=Object.entries(s.records).filter(([,r])=>r.pending||r.desired).sort((a,b)=>(priority[(a[1].pending?.payload??a[1].desired).kind]??9)-(priority[(b[1].pending?.payload??b[1].desired).kind]??9));
  for(const [rid,r] of ready.slice(0,24)){
   this.guard();
   if(!r.pending){
    const payload=clone(r.desired),bytes=validate(payload);
    try{r.pending={payload,envelope:await c.encryptRecord(this.key,{ownerId:this.owner,keyId:this.keyId,recordId:rid,revision:r.rev+1,mutationId:g.crypto.randomUUID()},bytes)};}
    finally{bytes.fill(0);}
    await this.save(s); // durable exact request before transmission
   }
   const p=r.pending,result=await this.transport.push(clone(p.envelope));this.guard();
   if(result?.recordId!==rid||!Number.isSafeInteger(result.revision)||!Number.isSafeInteger(result.seq)||result.seq<0)fail('INVALID_REPLY');
   if(result.status==='accepted'){
    if(result.revision!==p.envelope.revision||result.seq<1)fail('INVALID_REPLY');
    r.rev=result.revision;r.seq=result.seq;r.base=p.payload;delete r.pending;
    if(equal(r.desired,r.base))delete r.desired;sent++;
   }else if(result.status==='conflict'){
    if(!result.envelope||result.envelope.recordId!==rid||result.revision!==result.envelope.revision||result.revision<r.rev)fail('REVISION_ROLLBACK');
    await this.remote(s,{seq:result.seq,envelope:result.envelope});conflicts++;
   }else fail('INVALID_REPLY');
   await this.save(s);
  }
  for(let i=0;i<16;i++){
   this.guard();const p=await this.transport.pull(s.cursor);this.guard();
   if(!p||!Array.isArray(p.items)||p.items.length>2||!Number.isSafeInteger(p.next)||p.next<s.cursor||typeof p.more!=='boolean')fail('INVALID_REPLY');
   let last=s.cursor;
   for(const item of p.items){if(item.seq<=last||item.seq>p.next)fail('INVALID_CURSOR');await this.remote(s,item);last=item.seq;received++;}
   if(p.items.length&&last!==p.next||p.more&&p.next<=s.cursor)fail('INVALID_CURSOR');
   s.cursor=p.next;await this.save(s);if(!p.more)break;
  }
  return {sent,received,conflicts,pending:Object.values(s.records).filter(r=>r.pending||r.desired).length,cursor:s.cursor};
 });}
 view(){return this.serial(async()=>{const s=await this.read();return Object.entries(s.records).map(([id,r])=>({id,revision:r.rev,payload:clone(r.desired??r.base),pending:!!(r.pending||r.desired)})).filter(x=>x.payload);});}
}
function schedule(replica,{interval=90000,onState=()=>{},online=()=>true,timers=g}={}){
 let stopped=false,timer=null,running=false,failures=0;
 function later(ms){if(!stopped){timers.clearTimeout(timer);timer=timers.setTimeout(tick,ms);}}
 async function tick(){
  if(stopped||running)return;
  if(!online()){onState({phase:'offline'});later(interval);return;}
  running=true;try{onState({phase:'syncing'});const r=await replica.cycle();if(stopped)return;failures=0;onState({phase:'ready',...r});later(r.pending?1000:interval);}
  catch(e){if(stopped)return;failures++;onState({phase:e.message==='SESSION_CHANGED'?'locked':'retry',code:String(e.code??e.message)});later(['LOCAL_BUSY','STALE_LOCAL_MODEL','SYNC_OTHER_TAB'].includes(e.message)?2000:Math.min(300000,interval*2**Math.min(failures,4)));}
  finally{running=false;}
 }
 return {start(){later(0);},wake(){later(0);},stop(){stopped=true;timers.clearTimeout(timer);replica.close();}};
}
g.OrganizerSyncEngine=Object.freeze({Replica,stableId,validate,canon,schedule});
})(globalThis);
