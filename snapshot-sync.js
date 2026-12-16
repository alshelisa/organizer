/* Canonical migration projection. Native data remains unchanged until a separately validated import. */
(function(g){
'use strict';
const engine=g.OrganizerSyncEngine,enc=new TextEncoder();
const kinds=['passwords','notes','tasks','folders','logs'];
const fail=(s='INVALID_SOURCE')=>{throw Error(s)};
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x)&&x.length===36;
const localId=n=>Number.isSafeInteger(n)&&n>0;
const own=x=>x&&!x.shared&&!x.remoteId;
const array=x=>Array.isArray(x)?x:fail();
const b64=b=>{let s='';for(let i=0;i<b.length;i+=8192)s+=String.fromCharCode(...b.subarray(i,i+8192));return btoa(s);};
function unb64(s){if(typeof s!=='string'||!/^[A-Za-z0-9+/]*={0,2}$/.test(s))fail();const x=Uint8Array.from(atob(s),c=>c.charCodeAt(0));if(b64(x)!==s)fail();return x;}
const hash=async b=>Array.from(new Uint8Array(await g.crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('');
const field=(o,k,def='')=>o[k]??def;
const bool=x=>x===true||x===1;
const parseArray=x=>Array.isArray(x)?x:typeof x==='string'&&x.trim()?array(JSON.parse(x)):[];
const localKey=(kind,n)=>kind+':'+n;
const getId=(owner,device,local)=>engine.stableId('myorganizer/v1/local',owner,device,local);
const wrap=(kind,value)=>({v:1,kind,deleted:false,value});
async function* entries(owner,snapshot,guard=()=>true,aliases={}){
 if(!uuid(owner)||!snapshot||snapshot.schema!=='myorganizer-personal-v1'||!uuid(snapshot.deviceId)||!['android','web'].includes(snapshot.source))fail();
 const device=snapshot.deviceId,refs=new Map(),seen=new Set();
 const recordId=local=>aliases.records?.[local]??getId(owner,device,local);
 const check=()=>{if(!guard())fail('SESSION_CHANGED')};
 const rowCheck=x=>{if(!own(x)||!localId(x.id))fail();};
 for(const a of array(snapshot.attachments)){
  check();if(!a||typeof a.id!=='string'||!a.id||refs.has(a.id))fail();
  const bytes=unb64(a.bytes);
  try{
   const digest=await hash(bytes),manifestLocal='attachment:'+digest,assetId=await getId(owner,device,manifestLocal),chunks=[];
   const alias=aliases.assets?.[a.id];
   if(alias&&alias.sha256===digest&&uuid(alias.id)){refs.set(a.id,alias.id);continue;}
   if(!seen.has(manifestLocal)){
    seen.add(manifestLocal);
    for(let off=0,index=0;off<bytes.length;off+=180000,index++){
     check();const local='chunk:'+digest+':'+index;
     chunks.push(await getId(owner,device,local));
     yield {local,payload:wrap('chunk',{assetId,index,bytes:b64(bytes.subarray(off,off+180000))})};
    }
    yield {local:manifestLocal,payload:wrap('attachment',{bytes:bytes.length,sha256:digest,chunks})};
   }
   refs.set(a.id,assetId);
  }finally{bytes.fill(0);}
 }
 const file=x=>{if(!refs.has(x))fail('MISSING_ATTACHMENT');return refs.get(x)};
 async function entry(kind,x,deletedAt=null){
  rowCheck(x);const local=localKey(kind,x.id);
  if(seen.has(local))fail('DUPLICATE_LOCAL_ID');seen.add(local);
  const common={title:field(x,'title'),category:field(x,'category'),updatedAt:field(x,'updatedAt',0),deletedAt:deletedAt??x.deletedAt??null};
  let value;
  switch(kind){
   case 'passwords':value={...common,site:field(x,'site'),login:field(x,'login'),password:field(x,'password'),comment:field(x,'comment')};break;
   case 'notes':{
    let blocks=x.blocks??parseArray(x.richJson);
    if(!Array.isArray(blocks))fail();
    blocks=blocks.map(b=>{if(!b||typeof b.t!=='string')fail();return ['audio','image'].includes(b.t)?{...b,id:file(b.id)}:{...b};});
    // Legacy html is preserved; do not load embedded attachment tags without validating their references.
    if(!blocks.length&&x.html&&/att-img|att-audio/.test(x.html))fail('LEGACY_HTML_REQUIRES_CONVERSION');
    value={...common,body:field(x,'body'),html:field(x,'html'),blocks,color:field(x,'color',0),isChecklist:bool(x.isChecklist),createdAt:field(x,'createdAt',null),pinned:bool(x.pinned)};break;
   }
   case 'tasks':value={...common,description:field(x,'description'),dueAt:field(x,'dueAt',null),remind:bool(x.remind),priority:field(x,'priority',1),done:bool(x.done),createdAt:field(x,'createdAt',0),repeatType:field(x,'repeatType',0),repeatInterval:field(x,'repeatInterval',1),repeatDays:field(x,'repeatDays',0),subtasks:field(x,'subtasks'),doneAt:field(x,'doneAt',0),images:parseArray(x.images).map(file)};break;
   case 'folders':value={name:field(x,'name'),color:field(x,'color',0),emoji:field(x,'emoji'),sortOrder:field(x,'sortOrder',0)};break;
   case 'logs':if(!localId(x.taskId))fail();value={title:field(x,'title'),category:field(x,'category'),priority:field(x,'priority',1),dueDay:field(x,'dueDay',null),completedAt:field(x,'completedAt',0),taskRecordId:await recordId(localKey('tasks',x.taskId))};break;
   default:fail();
  }
  return {local,payload:wrap(kind,value)};
 }
 for(const kind of kinds)for(const x of array(snapshot.records[kind])){check();yield await entry(kind,x);}
 for(const t of array(snapshot.trash)){
  check();if(!t||![0,1,2].includes(t.kind)||!Number.isSafeInteger(t.deletedAt))fail();yield await entry(kinds[t.kind],t.item,t.deletedAt);
  if(t.kind===2)for(const l of array(t.logs??[]))yield await entry('logs',l);
 }
}
async function reconstructAsset(view,assetId){
 const map=new Map(view.map(x=>[x.id,x.payload])),p=map.get(assetId);
 if(!p||p.kind!=='attachment'||p.deleted)fail('ATTACHMENT_PENDING');
 const m=p.value;if(!Number.isSafeInteger(m.bytes)||m.bytes<0||m.bytes>128*1024*1024||!Array.isArray(m.chunks)||m.chunks.length!==Math.ceil(m.bytes/180000)||new Set(m.chunks).size!==m.chunks.length)fail();
 const bytes=new Uint8Array(m.bytes);
 try{
 for(let i=0;i<m.chunks.length;i++){
  const x=map.get(m.chunks[i]);if(!x||x.deleted||x.kind!=='chunk'||x.value.assetId!==assetId||x.value.index!==i)fail('ATTACHMENT_PENDING');
  const b=unb64(x.value.bytes);try{if(b.length!==Math.min(180000,m.bytes-i*180000))fail();bytes.set(b,i*180000);}finally{b.fill(0);}
 }
 if(await hash(bytes)!==m.sha256)fail('ATTACHMENT_CORRUPT');return bytes;
 }catch(e){bytes.fill(0);throw e;}
}
async function candidate(view){
 // Only returns canonical values, NOT a write into any application model. Caller must atomically map IDs and validate/sanitize rich text.
 const rows=view.filter(x=>x.payload&&!['chunk','attachment','meta'].includes(x.payload.kind));
 const ids=new Set(rows.map(x=>x.id));
 const pending=[];
 for(const r of rows){if(r.payload.deleted)continue;let list=[];const v=r.payload.value;
  if(r.payload.kind==='notes')list=array(v.blocks).filter(b=>['image','audio'].includes(b.t)).map(b=>b.id);
  if(r.payload.kind==='tasks')list=array(v.images);
  for(const id of list){try{const b=await reconstructAsset(view,id);b.fill(0);}catch{pending.push(r.id);break;}}
  if(r.payload.kind==='logs'&&!ids.has(v.taskRecordId))pending.push(r.id);
 }
 return {rows,pending:[...new Set(pending)]};
}
g.OrganizerSnapshotSync=Object.freeze({entries,reconstructAsset,candidate});
})(globalThis);
