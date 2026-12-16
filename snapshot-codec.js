/* Local migration checkpoint protocol. Encrypts a complete, bounded byte snapshot. */
(function(g){
  'use strict';
  const c=g.OrganizerVaultCrypto, utf8=s=>new TextEncoder().encode(s), text=b=>new TextDecoder('utf-8',{fatal:true}).decode(b);
  const MAX=32*1024*1024, CHUNK=c.MAX_PLAINTEXT_BYTES, UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const fail=()=>{throw Error('INVALID_SNAPSHOT');}, id=x=>typeof x==='string'&&UUID.test(x)&&x.length===36;
  const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
  const hash=async b=>new Uint8Array(await g.crypto.subtle.digest('SHA-256',b));
  async function chunkId(s,i){
    const b=(await hash(utf8('myorganizer/v1/snapshot/chunk\n'+s+'\n'+i))).slice(0,16);
    b[6]=(b[6]&15)|80;b[8]=(b[8]&63)|128;
    const h=hex(b);return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);
  }
  function identity(ownerId,keyId,snapshotId,recordId){return {ownerId,keyId,recordId,revision:1,mutationId:snapshotId};}
  const guard=fn=>{if(fn&&!fn())throw Error('SESSION_CHANGED');};
  async function seal(key,ownerId,keyId,deviceId,bytes,isCurrent){
    if(![ownerId,keyId,deviceId].every(id)||!(bytes instanceof Uint8Array)||bytes.length>MAX)fail();
    const snapshotId=g.crypto.randomUUID(),num=Math.ceil(bytes.length/CHUNK),digest=hex(await hash(bytes)),chunks=[];
    const head=utf8(['myorganizer/v1/snapshot',snapshotId,deviceId,bytes.length,digest,num].join('\n'));
    for(let i=0;i<num;i++){guard(isCurrent);chunks.push(await c.encryptRecord(key,identity(ownerId,keyId,snapshotId,await chunkId(snapshotId,i)),bytes.subarray(i*CHUNK,(i+1)*CHUNK)));}
    const header=await c.encryptRecord(key,identity(ownerId,keyId,snapshotId,snapshotId),head);
    guard(isCurrent);return {v:1,ownerId,keyId,snapshotId,header,chunks};
  }
  async function open(key,ownerId,keyId,deviceId,bundle,isCurrent){
    if(!bundle||bundle.v!==1||bundle.ownerId!==ownerId||bundle.keyId!==keyId||!id(bundle.snapshotId)||!Array.isArray(bundle.chunks)||bundle.chunks.length>MAX/CHUNK||!id(deviceId))fail();
    const s=bundle.snapshotId;
    const raw=await c.decryptRecord(key,identity(ownerId,keyId,s,s),bundle.header);
    const h=text(raw).split('\n');raw.fill(0);
    const len=Number(h[3]),num=Number(h[5]);
    if(h.length!==6||h[0]!=='myorganizer/v1/snapshot'||h[1]!==s||h[2]!==deviceId||!Number.isSafeInteger(len)||len<0||len>MAX||String(len)!==h[3]||!/^[a-f0-9]{64}$/.test(h[4])||num!==Math.ceil(len/CHUNK)||String(num)!==h[5]||bundle.chunks.length!==num)fail();
    const out=new Uint8Array(len);
    try{
      for(let i=0;i<num;i++){guard(isCurrent);const b=await c.decryptRecord(key,identity(ownerId,keyId,s,await chunkId(s,i)),bundle.chunks[i]);try{if(b.length!==Math.min(CHUNK,len-i*CHUNK))fail();out.set(b,i*CHUNK);}finally{b.fill(0);}}
      if(hex(await hash(out))!==h[4])fail();guard(isCurrent);return out;
    }catch(e){out.fill(0);throw e;}
  }
  g.OrganizerSnapshotCodec=Object.freeze({seal,open,MAX_BYTES:MAX});
})(globalThis);
