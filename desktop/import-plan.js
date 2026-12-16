/* Dry-run import into native row formats. Deliberately does not write to running UI/Room.
   Live commit needs verified atomic mapping and attachment staging on each platform. */
(function(g){
'use strict';
const S=g.OrganizerSnapshotSync,uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const kindset=new Set(['passwords','notes','tasks','folders','logs']);
const own=x=>x&&!x.shared&&!x.remoteId;
const fail=s=>{throw Error(s||'INVALID_IMPORT')};
function native(kind,v,platform,taskId){
 const common={title:v.title??'',category:v.category??'',updatedAt:v.updatedAt??0};
 let r;
 switch(kind){
 case 'passwords':r={...common,site:v.site??'',login:v.login??'',password:v.password??'',comment:v.comment??''};break;
 case 'notes':r={...common,body:v.body??'',color:v.color??0,isChecklist:!!v.isChecklist,pinned:!!v.pinned,createdAt:v.createdAt??null};
   if(platform==='web'){r.blocks=structuredClone(v.blocks??[]);r.html=v.html??'';}
   else{r.richJson=JSON.stringify(v.blocks??[]);r.isChecklist=+r.isChecklist;r.pinned=+r.pinned;r.photoCount=(v.blocks??[]).filter(b=>b.t==='image').length;r.audioCount=(v.blocks??[]).filter(b=>b.t==='audio').length;}
   break;
 case 'tasks':r={...common,description:v.description??'',dueAt:v.dueAt??null,remind:!!v.remind,priority:v.priority??1,done:!!v.done,createdAt:v.createdAt??0,repeatType:v.repeatType??0,repeatInterval:v.repeatInterval??1,repeatDays:v.repeatDays??0,subtasks:v.subtasks??'',doneAt:v.doneAt??0,shared:false,remoteId:'',images:structuredClone(v.images??[])};
   if(platform==='android'){r.images=JSON.stringify(r.images);r.done=+r.done;r.remind=+r.remind;r.shared=0;for(const k of ['authorId','doneBy','assignee','editedBy'])r[k]='';}
   break;
 case 'folders':r={name:v.name??'',color:v.color??0,emoji:v.emoji??'',sortOrder:v.sortOrder??0,shared:platform==='android'?0:false,remoteId:''};break;
 case 'logs':if(!taskId)fail('MISSING_TASK');r={title:v.title??'',category:v.category??'',priority:v.priority??1,dueDay:v.dueDay??null,completedAt:v.completedAt??0,taskId,shared:platform==='android'?0:false};break;
 default:fail();
 }
 if(platform==='android'&&['passwords','notes','tasks'].includes(kind))r.deletedAt=v.deletedAt??null;
 return r;
}
async function plan({view,local,bindings={},platform='web',minimumId=1}){
 if(!['web','android'].includes(platform)||!Array.isArray(view)||!local||typeof local!=='object')fail();
 const {rows,pending}=await S.candidate(view);const wait=new Set(pending),mapping=structuredClone(bindings),reserved=new Map(),seen=new Set(),writes=[],deletions=[],blocked=[];
 let max=Math.max(0,minimumId-1);
 for(const k of kindset){
  if(!Array.isArray(local[k]))fail();let list=local[k];
  const ids=new Set();for(const r of list){if(!Number.isSafeInteger(r.id)||r.id<=0||ids.has(r.id))fail();ids.add(r.id);max=Math.max(max,r.id);}reserved.set(k,new Map(list.map(r=>[r.id,r])));
 }
 // Existing local mapping must be injective per native kind, never point at a shared row.
 const used=new Set();
 for(const [rid,m] of Object.entries(mapping)){
  if(!uuid(rid)||!kindset.has(m.kind)||!Number.isSafeInteger(m.localId)||m.localId<=0)fail();
  const old=reserved.get(m.kind).get(m.localId),tag=m.kind+':'+m.localId;
  if(old&&!own(old)||used.has(tag))fail('MAPPING_COLLISION');used.add(tag);max=Math.max(max,m.localId);
 }
 for(const row of rows){
  if(!uuid(row.id)||seen.has(row.id)||!kindset.has(row.payload.kind))fail();seen.add(row.id);
  if(row.pending||wait.has(row.id)){blocked.push(row.id);continue;}
  const p=row.payload,old=mapping[row.id];
  if(old&&old.kind!==p.kind)fail('KIND_CHANGED');
  if(p.deleted){if(old)deletions.push({recordId:row.id,...old});continue;}
  if(!old){if(max>=Number.MAX_SAFE_INTEGER)fail('ID_EXHAUSTED');mapping[row.id]={kind:p.kind,localId:++max};}
 }
 for(const row of [...rows].sort((a,b)=>(a.payload.kind==='logs')-(b.payload.kind==='logs'))){
  if(row.pending||wait.has(row.id)||row.payload.deleted)continue;
  const p=row.payload,m=mapping[row.id],v=p.value;
  if(!m)fail();
  if(p.kind==='logs'&&(!mapping[v.taskRecordId]||mapping[v.taskRecordId].kind!=='tasks'||wait.has(v.taskRecordId))){blocked.push(row.id);continue;}
  const r=native(p.kind,v,platform,mapping[v.taskRecordId]?.localId);r.id=m.localId;
  if(p.conflictOf){r.syncConflictOf=p.conflictOf;if(typeof r.title==='string')r.title+=' (конфликт)';else if(typeof r.name==='string')r.name+=' (конфликт)';}
  // Web trash is separate; stage 7 dry-run describes placement and does not remove originals.
  const trashAt=platform==='web'&&['passwords','notes','tasks'].includes(p.kind)?v.deletedAt??null:null;
  const attachIds=p.kind==='notes'?(v.blocks??[]).filter(b=>b.t==='audio'||b.t==='image').map(b=>b.id):p.kind==='tasks'?(v.images??[]):[];
  writes.push({recordId:row.id,kind:p.kind,row:r,trashAt,attachIds,requiresLocalPasswordEncryption:platform==='android'&&p.kind==='passwords',requiresHtmlValidation:p.kind==='notes'});
 }
 return {mapping,writes,deletions,blocked:[...new Set(blocked)],nextId:max+1};
}
g.OrganizerImportPlan=Object.freeze({plan});
})(globalThis);
