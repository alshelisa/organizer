/* Separate owner/key-bound encrypted journal, compare-and-swap writes across tabs. */
(function(g){
'use strict';
const enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true}),MAX=100*1024*1024;
function create({owner,keyId,key,adapter,current}){
 const secret=key.slice();let stamp=null,closed=false;
 const guard=()=>{if(closed||!current())throw Error('SESSION_CHANGED')};
 const aad=enc.encode('myorganizer/v1/sync-journal\n'+owner+'\n'+keyId);
 const aes=()=>g.crypto.subtle.importKey('raw',secret,{name:'AES-GCM'},false,['encrypt','decrypt']);
 return {
  async read(){
   guard();const x=await adapter.read(owner);guard();stamp=x?.stamp??null;if(!x)return null;
   if(x.owner!==owner||x.keyId!==keyId||typeof x.stamp!=='string'||!(x.nonce instanceof Uint8Array)||x.nonce.length!==12||!(x.data instanceof Uint8Array)||x.data.length<16||x.data.length>MAX+16)throw Error('INVALID_SYNC_JOURNAL');
   const bytes=new Uint8Array(await g.crypto.subtle.decrypt({name:'AES-GCM',iv:x.nonce,additionalData:aad},await aes(),x.data));
   try{guard();return JSON.parse(dec.decode(bytes));}finally{bytes.fill(0);}
  },
  async write(s,valid){
   guard();if(!valid()||s.owner!==owner||s.keyId!==keyId)throw Error('SESSION_CHANGED');
   const bytes=enc.encode(JSON.stringify(s));if(bytes.length>MAX){bytes.fill(0);throw Error('JOURNAL_QUOTA');}
   try{const nonce=g.crypto.getRandomValues(new Uint8Array(12)),data=new Uint8Array(await g.crypto.subtle.encrypt({name:'AES-GCM',iv:nonce,additionalData:aad},await aes(),bytes)),next=g.crypto.randomUUID();
    guard();await adapter.cas(owner,stamp,{owner,keyId,stamp:next,nonce,data},()=>!closed&&current()&&valid());stamp=next;guard();
   }finally{bytes.fill(0);}
  },
  close(){closed=true;secret.fill(0);}
 };
}
g.OrganizerSyncJournal=Object.freeze({create});
})(globalThis);
