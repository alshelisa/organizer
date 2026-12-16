/* Read-only legacy Web model -> personal migration snapshot. */
(function(g){
  'use strict';
  const fail=()=>{throw Error('INVALID_LOCAL_DATA');};
  const list=x=>{if(!Array.isArray(x))fail();return x;};
  const validId=x=>Number.isSafeInteger(x)&&x>0;
  const rows=x=>{const seen=new Set();return list(x).map(r=>{if(!r||typeof r!=='object'||Array.isArray(r)||!validId(r.id)||seen.has(r.id))fail();seen.add(r.id);return structuredClone(r);});};
  const own=r=>!r.shared&&!r.remoteId;
  const fileId=x=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
  const b64=b=>{let s='';for(let i=0;i<b.length;i+=8192)s+=String.fromCharCode(...b.subarray(i,i+8192));return btoa(s);};
  async function collect(v,deviceId,readFile,legacyBlocks,guard=()=>true){
    if(!v||v.v!==2||!fileId(deviceId))fail();
    const allTasks=rows(v.tasks),allFolders=rows(v.folders),sharedIds=new Set(allTasks.filter(r=>!own(r)).map(r=>r.id));
    const personal={passwords:rows(v.passwords).filter(own),notes:rows(v.notes).filter(own),tasks:allTasks.filter(own),folders:allFolders.filter(own),logs:rows(v.logs).filter(r=>own(r)&&!sharedIds.has(r.taskId))};
    const kinds=['passwords','notes','tasks'];
    const existing=Object.fromEntries(kinds.map(k=>[k,new Set(personal[k].map(r=>r.id))]));
    const trash=[];
    for(const t of list(v.trash??[])){
      if(!t||!Number.isInteger(t.kind)||!kinds[t.kind]||!t.item||!validId(t.item.id)||!Number.isSafeInteger(t.deletedAt))fail();
      if(!own(t.item))continue;
      if(existing[kinds[t.kind]].has(t.item.id))fail();
      existing[kinds[t.kind]].add(t.item.id);
      const r={kind:t.kind,item:structuredClone(t.item),deletedAt:t.deletedAt};
      if(t.kind===2){r.logs=rows(t.logs??[]).filter(l=>own(l)&&l.taskId===t.item.id);}
      trash.push(r);
    }
    const ids=new Set();
    function add(x){if(!fileId(x)&&!(typeof x==="string"&&/^s_[a-f0-9]{24}$/.test(x)))fail();ids.add(x);}
    function note(n){
      const blocks=n.blocks??(n.html?legacyBlocks(n.html):[]);
      if(n.blocks==null&&n.html){n.blocks=blocks;n.html="";}
      for(const b of list(blocks)){if(!b||typeof b.t!=='string')fail();if(b.t==='image'||b.t==='audio')add(b.id);}
    }
    function task(t){for(const id of list(t.images??[]))add(id);}
    personal.notes.forEach(note);personal.tasks.forEach(task);
    trash.forEach(t=>{if(t.kind===1)note(t.item);if(t.kind===2)task(t.item);});
    const attachments=[],payload={schema:'myorganizer-personal-v1',source:'web',deviceId,records:personal,trash,attachments,meta:{folderColors:structuredClone(v.folderColors??{}),statsStart:v.statsStart??null,nextId:v.nextId??null}};
    let estimate=new TextEncoder().encode(JSON.stringify(payload)).length;
    if(estimate>g.OrganizerSnapshotCodec.MAX_BYTES)throw Error('SNAPSHOT_TOO_LARGE');
    for(const id of [...ids].sort()){
      if(!guard())throw Error('SESSION_CHANGED');
      const bytes=await readFile(id);
      if(!(bytes instanceof Uint8Array))throw Error('MISSING_ATTACHMENT');
      try{
        estimate+=Math.ceil(bytes.length/3)*4+128;
        if(estimate>g.OrganizerSnapshotCodec.MAX_BYTES)throw Error('SNAPSHOT_TOO_LARGE');
        attachments.push({id,bytes:b64(bytes)});
      }finally{bytes.fill(0);}
    }
    if(!guard())throw Error('SESSION_CHANGED');
    const bytes=new TextEncoder().encode(JSON.stringify(payload));
    if(bytes.length>g.OrganizerSnapshotCodec.MAX_BYTES){bytes.fill(0);throw Error('SNAPSHOT_TOO_LARGE');}
    return {bytes,counts:{passwords:personal.passwords.length,notes:personal.notes.length,tasks:personal.tasks.length,folders:personal.folders.length,logs:personal.logs.length,trash:trash.length,attachments:attachments.length}};
  }
  g.OrganizerPersonalSource=Object.freeze({collect});
})(globalThis);
