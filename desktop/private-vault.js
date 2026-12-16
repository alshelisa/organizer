/* Account-bound key setup and local-only snapshot staging. */
(function(g){
  'use strict';
  const accounts=g.OrganizerAccounts,crypto=g.OrganizerVaultCrypto,codec=g.OrganizerSnapshotCodec;
  const events=new EventTarget();let store,active=null,draft=null,epoch=0,busy=false,sync=null,syncState={phase:"paused"},loginSecret=null,initializing=false,lastSuccess=null;
  const emit=()=>events.dispatchEvent(new Event('change'));
  function stopSync(){if(sync){sync.scheduler?.stop();sync.replica?.close();sync.journal?.close();sync=null;}syncState={phase:"paused"};}
  function wipe(){stopSync();epoch++;loginSecret=null;lastSuccess=null;if(active)active.key.fill(0);if(draft)draft.masterKey.fill(0);active=draft=null;emit();}
  accounts.subscribe(()=>{const p=accounts.profile();if(!p||active&&active.owner!==p.id||draft&&draft.manifest.ownerId!==p.id)wipe();else {emit();queueMicrotask(resumeLive);}});
  function context(){const p=accounts.profile();if(!p||!store)throw Error('NOT_AUTHENTICATED');const e=epoch;return {owner:p.id,valid:()=>epoch===e&&accounts.profile()?.id===p.id};}
  function check(ctx){if(!ctx.valid())throw Error('SESSION_CHANGED');}
  async function bound(ctx){const binding=await store.binding();check(ctx);if(binding&&binding!==ctx.owner)throw Error('OTHER_ACCOUNT');}
  function encodeKey(b){return Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');}
  function decodeKey(s){if(typeof s!=='string'||!/^([0-9a-f]{2}){32}$/.test(s))throw Error('INVALID_KEY');return Uint8Array.from(s.match(/../g),x=>parseInt(x,16));}
  async function exclusive(fn){if(busy)throw Error('BUSY');busy=true;emit();try{return await fn();}finally{busy=false;emit();}}
  async function cache(ctx,m,key){
    let success=false;
    try{check(ctx);await bound(ctx);await store.writeKey({ownerId:ctx.owner,keyId:m.keyId,key:encodeKey(key)},ctx.valid);check(ctx);
      if(active)active.key.fill(0);active={owner:ctx.owner,keyId:m.keyId,key};success=true;emit();
    }finally{if(!success)key.fill(0);}
  }
  async function status(){const ctx=context();await bound(ctx);const m=await accounts.vaultManifest();check(ctx);
    if(!m)return 'new';
    if(active?.owner===ctx.owner&&active.keyId===m.keyId)return 'ready';
    let saved;try{saved=await store.readKey();}catch{return 'recover';}check(ctx);
    if(saved?.ownerId===ctx.owner&&saved.keyId===m.keyId){let key;try{key=decodeKey(saved.key);}catch{return 'recover';}check(ctx);active={owner:ctx.owner,keyId:m.keyId,key};emit();return 'ready';}
    return 'recover';
  }
  async function prepare(){return exclusive(async()=>{const ctx=context();await bound(ctx);if(await accounts.vaultManifest())throw Error('VAULT_KEY_EXISTS');check(ctx);
    if(draft)draft.masterKey.fill(0);draft=null;const created=await crypto.create(ctx.owner);
    if(!ctx.valid()){created.masterKey.fill(0);throw Error('SESSION_CHANGED');}draft=created;return created.recoveryCode;});}
  async function commit(code){return exclusive(async()=>{const ctx=context();if(!draft||draft.manifest.ownerId!==ctx.owner||code!==draft.recoveryCode)throw Error('CODE_MISMATCH');
    const d=draft;await bound(ctx);const m=await accounts.vaultManifest(d.manifest);check(ctx);
    if(!m||Object.keys(d.manifest).some(k=>m[k]!==d.manifest[k]))throw Error('VAULT_KEY_EXISTS');
    // Keep draft for retry if cache write failed; account transition clears it.
    const key=d.masterKey.slice();await cache(ctx,m,key);if(draft===d){d.masterKey.fill(0);draft=null;}
  });}
  async function recover(code){return exclusive(async()=>{const ctx=context();await bound(ctx);const m=await accounts.vaultManifest();check(ctx);if(!m)throw Error('NO_KEY');const key=await crypto.recover(ctx.owner,m,code.trim());await cache(ctx,m,key);});}
  async function stage(confirmed){return exclusive(async()=>{
    if(confirmed!==true)throw Error('CONFIRM_REQUIRED');const ctx=context();await bound(ctx);
    if(await status()!=='ready'||!active)throw Error('NO_KEY');check(ctx);
    const key=active.key.slice(),keyId=active.keyId;
    let source,verified;try{
      const device=await store.deviceId();check(ctx);
      source=await store.personal(device,ctx.valid);check(ctx);
      const packageData=await codec.seal(key,ctx.owner,keyId,device,source.bytes,ctx.valid);
      verified=await codec.open(key,ctx.owner,keyId,device,packageData,ctx.valid);
      if(verified.length!==source.bytes.length||!verified.every((b,i)=>b===source.bytes[i]))throw Error('VERIFY_FAILED');
      check(ctx);await store.commitSnapshot(ctx.owner,packageData,ctx.valid);check(ctx);
      const persisted=await store.readSnapshot();
      if(persisted?.snapshotId!==packageData.snapshotId)throw Error('VERIFY_FAILED');
      verified.fill(0);verified=await codec.open(key,ctx.owner,keyId,device,persisted,ctx.valid);
      if(verified.length!==source.bytes.length||!verified.every((b,i)=>b===source.bytes[i]))throw Error('VERIFY_FAILED');
      check(ctx);await store.markVerified(ctx.owner,packageData.snapshotId,ctx.valid);check(ctx);
      return source.counts;
    }finally{key.fill(0);source?.bytes.fill(0);verified?.fill(0);}
  });}
  // Test checkpoint only: exchange verified prepared copies, never overwrite the original vault.
  async function startPreparedSync(confirmed){return exclusive(async()=>{
    if(confirmed!==true)throw Error('CONFIRM_REQUIRED');
    const ctx=context();await bound(ctx);if(await status()!=='ready'||!active)throw Error('NO_KEY');check(ctx);
    if(await store.binding()!==ctx.owner||await store.snapshotStale()!==false)throw Error('PREPARE_FIRST');
    const snapshot=await store.readSnapshot(),device=await store.deviceId(),key=active.key.slice(),keyId=active.keyId;
    const journal=g.OrganizerSyncJournal.create({owner:ctx.owner,keyId,key,adapter:store.syncJournal,current:ctx.valid});
    const replica=new g.OrganizerSyncEngine.Replica({owner:ctx.owner,keyId,key,store:journal,
      transport:{push:e=>accounts.privateSync('push',e),pull:after=>accounts.privateSync('pull',{after})},current:ctx.valid});
    let bytes;try{
      bytes=await codec.open(key,ctx.owner,keyId,device,snapshot,ctx.valid);
      const prepared=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
      const entries=[];for await(const e of g.OrganizerSnapshotSync.entries(ctx.owner,prepared,ctx.valid))entries.push(e);
      await replica.reconcile(device,entries,{complete:true});check(ctx);
      stopSync();const scheduler=g.OrganizerSyncEngine.schedule(replica,{online:()=>g.navigator?.onLine!==false,onState:s=>{syncState=s;emit();}});
      sync={replica,journal,scheduler};scheduler.start();return true;
    }catch(e){replica.close();journal.close();throw e;}finally{key.fill(0);bytes?.fill(0);}
  });}
  function setState(phase,code){syncState={phase,code,lastSuccess};emit();}
  async function resumeLive(){
    if(!store?.liveAdapter||busy||sync||initializing||!accounts.profile())return;
    initializing=true;
    try{
      const ctx=context();await bound(ctx);
      setState('preparing');
      await exclusive(async()=>{
        let mode=await status();check(ctx);
        if(mode==='ready')return;
        const code=loginSecret?.owner===ctx.owner?loginSecret.code:null;
        if(!code)throw Error('LOGIN_AGAIN');
        if(mode==='new'){
          const created=await crypto.create(ctx.owner,code);
          try{await accounts.vaultManifest(created.manifest);}
          catch(e){if((e.code||e.message)!=='VAULT_KEY_EXISTS')throw e;}
          finally{created.masterKey.fill(0);}
        }
        const m=await accounts.vaultManifest();check(ctx);
        if(!m)throw Error('NO_KEY');
        let key;try{key=await crypto.recover(ctx.owner,m,code);}catch{throw Error('LEGACY_KEY');}
        await cache(ctx,m,key);
      });
      if(await store.binding()!==ctx.owner||await store.snapshotStale()!==false)await stage(true);
      check(ctx);
      await startLive(true);loginSecret=null;
    }catch(e){
      const code=e.code||e.message;
      setState(['LOGIN_AGAIN','LEGACY_KEY','OTHER_ACCOUNT'].includes(code)?'attention':'retry',code);
    }finally{initializing=false;}
  }
  g.setInterval?.(()=>{if(!sync&&syncState.phase!=='attention')void resumeLive();},15000)?.unref?.();
  g.addEventListener?.('online',()=>{if(sync)sync.scheduler?.wake?.();else void resumeLive();});
  async function startLive(confirmed){return exclusive(async()=>{
    const ctx=context();await bound(ctx);
    if(await status()!=='ready'||!active)throw Error('NO_KEY');check(ctx);
    if(await store.binding()!==ctx.owner||await store.snapshotStale()!==false)throw Error('PREPARE_FIRST');
    if(confirmed===true)await store.enableLive(ctx.owner,ctx.valid);
    else if(await store.liveEnabled()!==ctx.owner)throw Error('CONFIRM_REQUIRED');
    check(ctx);stopSync();
    const device=await store.deviceId(),key=active.key.slice(),keyId=active.keyId;
    const journal=g.OrganizerSyncJournal.create({owner:ctx.owner,keyId,key,adapter:store.syncJournal,current:ctx.valid});
    const replica=new g.OrganizerSyncEngine.Replica({owner:ctx.owner,keyId,key,store:journal,
      transport:{push:e=>accounts.privateSync('push',e),pull:after=>accounts.privateSync('pull',{after})},current:ctx.valid});
    key.fill(0);
    const live=new g.OrganizerLiveSync.LiveSync({owner:ctx.owner,keyId,device,replica,adapter:store.liveAdapter,current:ctx.valid});
    const proxy={cycle:()=>g.navigator?.locks?g.navigator.locks.request('organizer-live-sync:'+ctx.owner,{ifAvailable:true},lock=>{if(!lock)throw Error('SYNC_OTHER_TAB');return live.cycle();}):Promise.reject(Error('WEB_LOCKS_REQUIRED')),close:()=>live.close()};
    const scheduler=g.OrganizerSyncEngine.schedule(proxy,{online:()=>g.navigator?.onLine!==false,onState:s=>{if(s.phase==='ready'&&s.pending===0&&!(s.blocked>0))lastSuccess=Date.now();syncState={...s,lastSuccess};emit();}});
    sync={replica,journal,scheduler};scheduler.start();return true;
  });}
  async function pauseLive(){const ctx=context();stopSync();await store.enableLive(null,ctx.valid);emit();}
  g.OrganizerPrivateVault=Object.freeze({
    configure(adapter){if(store)throw Error('Already configured');store=adapter;},
    subscribe(fn){events.addEventListener('change',fn);return()=>events.removeEventListener('change',fn);},
    acceptLoginSecret(owner,code){loginSecret={owner,code};},retry:resumeLive,status:()=>exclusive(status),prepare,commit,recover,stage,startPreparedSync,startLive,pauseLive,stopSync(){stopSync();emit();},syncState:()=>({...syncState}),
    dropDraft(){if(draft)draft.masterKey.fill(0);draft=null;},
    async beforeVaultChange(){wipe();await store?.removeKey();},
    busy:()=>busy
  });
})(globalThis);
