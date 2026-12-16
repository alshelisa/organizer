/* Candidate live Web adapter. All native storage operations are injected, with a CAS model commit.
   No deployment or enabling of the existing public service is performed here. */
(function(g){
'use strict';
const E=g.OrganizerSyncEngine,S=g.OrganizerSnapshotSync,P=g.OrganizerImportPlan;
const field='organizerPrivateSyncV1',kinds=['passwords','notes','tasks','folders','logs'];
const own=r=>r&&!r.shared&&!r.remoteId;
const clone=structuredClone;
const fail=code=>{throw Error(code)};
const same=(a,b)=>a!==undefined&&b!==undefined&&E.canon(a)===E.canon(b);
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const digest=async payload=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(E.canon(payload)))));
const localKey=m=>m.kind+':'+m.localId;
function modelRows(m){
 const rows=Object.fromEntries(kinds.map(k=>[k,[...m[k]]]));
 for(const t of m.trash??[]){rows[kinds[t.kind]].push(t.item);if(t.kind===2)rows.logs.push(...(t.logs??[]));}
 return rows;
}
function metadata(model,owner,keyId){
 const m=model[field];
 if(!m)return {v:1,owner,keyId,mapping:{},baseline:{},applied:{},assets:{}};
 if(m.v!==1||m.owner!==owner||m.keyId!==keyId)fail('OTHER_ACCOUNT');
 return clone(m);
}
async function projection(owner,device,model,meta,adapter,valid){
 const snapshot=await adapter.snapshot(model,device,valid);
 const aliases={records:Object.fromEntries(Object.entries(meta.mapping).map(([id,m])=>[localKey(m),id])),assets:meta.assets};
 const records=new Map(),assets=[];
 try{
 for await(const e of S.entries(owner,snapshot,valid,aliases)){
  if(['attachment','chunk'].includes(e.payload.kind)){
   const id=await E.stableId('myorganizer/v1/local',owner,device,e.local);assets.push({...e,id});continue;
  }
  const id=aliases.records[e.local]??await E.stableId('myorganizer/v1/local',owner,device,e.local);
  const [kind,num]=e.local.split(':');const localId=Number(num);
  if(meta.mapping[id]&&localKey(meta.mapping[id])!==e.local)fail('MAPPING_COLLISION');
  meta.mapping[id]={kind,localId};records.set(id,{...e,hash:await digest(e.payload)});
 }
 return {records,assets};
 }finally{for(const a of snapshot.attachments??[])a.bytes='';}
}
function removeRow(model,m){
 const {kind,localId}=m;
 model[kind]=model[kind].filter(r=>r.id!==localId||!own(r));
 model.trash=model.trash.filter(t=>!(kinds[t.kind]===kind&&t.item.id===localId&&own(t.item)));
 if(kind==='logs')for(const t of model.trash)if(t.kind===2)t.logs=(t.logs??[]).filter(r=>r.id!==localId||!own(r));
}
function placeRow(model,w){
 const old=modelRows(model)[w.kind].find(r=>r.id===w.row.id);
 if(old&&!own(old))fail('MAPPING_COLLISION');
 // Preserve local-only fields, including task presentation settings. Remote canonical fields win.
 const r={...old,...w.row};
 removeRow(model,{kind:w.kind,localId:r.id});
 if(w.kind==='logs'){
  const trash=model.trash.find(t=>t.kind===2&&t.item.id===r.taskId&&own(t.item));
  if(trash){trash.logs=[...(trash.logs??[]),r];return;}
  if(!model.tasks.some(t=>t.id===r.taskId&&own(t)))fail('MISSING_TASK');
 }
 if(w.trashAt!==null&&w.trashAt!==undefined){
  model.trash.push({kind:kinds.indexOf(w.kind),item:r,deletedAt:w.trashAt,...(w.kind==='tasks'?{logs:[]}:{})});
 }else model[w.kind].push(r);
}
function moveTaskLogs(model,taskId,priorLogs){
 const trash=model.trash.find(t=>t.kind===2&&t.item.id===taskId&&own(t.item));
 const live=model.tasks.some(t=>t.id===taskId&&own(t));
 if(!trash&&!live)return; // permanent deletion leaves no task; existing local log history is not silently erased
 const logs=priorLogs.filter(l=>l.taskId===taskId&&own(l));
 const ids=new Set(logs.map(l=>l.id));
 model.logs=model.logs.filter(l=>!ids.has(l.id)||!own(l));
 if(trash){const existing=trash.logs??[];const known=new Set(existing.map(l=>l.id));trash.logs=[...existing,...logs.filter(l=>!known.has(l.id))];}
 else model.logs.push(...logs);
}
class LiveSync {
 constructor({owner,keyId,device,replica,adapter,current=()=>true}){Object.assign(this,{owner,keyId,device,replica,adapter,current});this.closed=false;this.running=false;}
 guard(){if(this.closed||!this.current())fail('SESSION_CHANGED');}
 close(){this.closed=true;this.replica.close();}
 async cycle(){
  if(this.running)fail('BUSY');this.running=true;
  try{
   this.guard();
   // Don't capture/apply while a draft or modal is active. The scheduler retries automatically.
   const before=this.adapter.read();if(!before||!this.adapter.canApply())fail('LOCAL_BUSY');
   const meta=metadata(before,this.owner,this.keyId),oldMeta=clone(meta);
   const batch=await projection(this.owner,this.device,before,meta,this.adapter,()=>!this.closed&&this.current());
   const existing=new Map((await this.replica.view()).map(r=>[r.id,r]));
   for(const a of batch.assets){this.guard();if(!same(existing.get(a.id)?.payload,a.payload))await this.replica.queue(a.id,a.payload);}
   for(const [id,r] of batch.records){
    this.guard();
    if(meta.baseline[id]!==r.hash&&!same(existing.get(id)?.payload,r.payload))await this.replica.queue(id,r.payload);
    meta.baseline[id]=r.hash;
   }
   for(const [id,m] of Object.entries(meta.mapping)){
    if(batch.records.has(id)||!meta.baseline[id])continue;
    this.guard();const p={v:1,kind:m.kind,deleted:true,value:null};
    if(!same(existing.get(id)?.payload,p))await this.replica.queue(id,p);
    meta.baseline[id]=null;
   }
   this.guard();
   let current=before;
   if(!same(meta,oldMeta)||!before[field]){
    current={...before,[field]:meta};
    await this.adapter.commit(before,current,()=>!this.closed&&this.current());
   }
   let outcome=await this.replica.cycle();this.guard();
   const bindingId=await E.stableId('myorganizer/v1/local',this.owner,this.owner,'shared-binding-v1');
   if(!(await this.replica.view()).some(r=>r.id===bindingId)){
    const shared=this.adapter.read()?.shared;
    if(this.adapter.canApply()&&shared?.code&&!shared.moved&&!shared.removed&&/^[a-f0-9]{32}$/.test(shared.memberId)){
     this.guard();await this.replica.queue(bindingId,{v:1,kind:'meta',deleted:false,value:{code:shared.code,memberId:shared.memberId}});
     outcome=await this.replica.cycle();this.guard();
    }
   }
   if(this.adapter.read()!==current||!this.adapter.canApply())fail('STALE_LOCAL_MODEL');
   const view=await this.replica.view(),next=clone(current),nextMeta=metadata(current,this.owner,this.keyId);
   next.trash??=[];const rows=modelRows(next);
   // Refuse corrupt local mappings before applying any remote record.
   const plan=await P.plan({view,local:rows,bindings:nextMeta.mapping,platform:'web',minimumId:next.nextId??1});
   const remote=new Map(view.map(r=>[r.id,r])),blocked=new Set(plan.blocked);
   const applicable=r=>r&&!r.pending&&!blocked.has(r.id)&&r.revision>(nextMeta.applied[r.id]??0);
   const priorLogs=rows.logs;
   nextMeta.mapping=plan.mapping;
   let changes=0;
   for(const w of plan.writes){
    this.guard();const r=remote.get(w.recordId);if(!applicable(r))continue;
    const original=batch.records.get(r.id);
    if(original&&same(original.payload,r.payload)){nextMeta.applied[r.id]=r.revision;continue;}
    if(w.requiresHtmlValidation)await this.adapter.validateNote(w.row);
    for(const id of w.attachIds){
     const bytes=await S.reconstructAsset(view,id);
     try{
      this.guard();await this.adapter.stageAsset(id,bytes,()=>!this.closed&&this.current());
      nextMeta.assets[id]={id,sha256:hex(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)))};
     }finally{bytes.fill(0);}
    }
    placeRow(next,w);
    if(w.kind==='tasks')moveTaskLogs(next,w.row.id,priorLogs);
    nextMeta.applied[r.id]=r.revision;changes++;
   }
   for(const d of plan.deletions){
    const r=remote.get(d.recordId);if(!applicable(r))continue;
    removeRow(next,d);nextMeta.applied[r.id]=r.revision;nextMeta.baseline[r.id]=null;changes++;
   }
   // Never allocate IDs used by any local row, including trash/shared rows or the historic counter.
   next.nextId=Math.max(next.nextId??1,plan.nextId);
   // Re-project the exact proposed model to prevent imported data from echoing as a fresh write.
   const applied=await projection(this.owner,this.device,next,nextMeta,this.adapter,()=>!this.closed&&this.current());
   for(const [id,r] of applied.records){
    if(!batch.records.has(id)||nextMeta.applied[id]!==meta.applied[id])nextMeta.baseline[id]=r.hash;
   }
   next[field]=nextMeta;
   this.guard();if(JSON.stringify(next)!==JSON.stringify(current))await this.adapter.commit(current,next,()=>!this.closed&&this.current());
   const binding=remote.get(bindingId);
   if(binding&&!binding.pending&&binding.payload.kind==='meta'&&!binding.payload.deleted&&this.adapter.canApply()){
    this.guard();await this.adapter.restoreShared?.(binding.payload.value,()=>!this.closed&&this.current()&&this.adapter.canApply());
   }
   return {...outcome,applied:changes,blocked:plan.blocked.length};
  }finally{this.running=false;}
 }
}
g.OrganizerLiveSync=Object.freeze({LiveSync,field});
})(globalThis);
