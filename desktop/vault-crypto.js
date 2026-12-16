/* My Organizer private vault protocol v1. No network or persistence. */
(function (g) {
  'use strict';
  const subtle=g.crypto.subtle, utf8=s=>new TextEncoder().encode(s);
  const MAX=262144, UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  const manifestFields=['v','ownerId','keyId','salt','nonce','wrappedKey'];
  const envelopeFields=['v','ownerId','keyId','recordId','revision','mutationId','nonce','ciphertext'];
  const identityFields=['ownerId','keyId','recordId','revision','mutationId'];
  const fail=()=>{throw new Error('INVALID_VAULT_DATA');};
  const id=x=>typeof x==='string'&&UUID.test(x)&&x.length===36;
  const exact=(x,fields)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===fields.length&&fields.every(f=>Object.hasOwn(x,f));
  const random=n=>g.crypto.getRandomValues(new Uint8Array(n));
  const bytes=(x,n)=>{if(!(x instanceof Uint8Array)||(n!==undefined&&x.length!==n))fail();return new Uint8Array(x);};
  function encode(x){let raw='';for(let i=0;i<x.length;i+=8192)raw+=String.fromCharCode(...x.subarray(i,i+8192));return btoa(raw).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}
  function decode(s,min,max=min){
    if(typeof s!=='string'||s.length>Math.ceil(max*4/3)||!/^[A-Za-z0-9_-]+$/.test(s))fail();
    const raw=atob(s.replace(/-/g,'+').replace(/_/g,'/')), b=Uint8Array.from(raw,c=>c.charCodeAt(0));
    if(b.length<min||b.length>max||encode(b)!==s)fail();return b;
  }
  function wrapContext(owner,key){if(!id(owner)||!id(key))fail();return utf8('myorganizer/v1/wrap\n'+owner+'\n'+key);}
  const recordContext=x=>{if(!id(x.ownerId)||!id(x.keyId)||!id(x.recordId)||!id(x.mutationId)||!Number.isSafeInteger(x.revision)||x.revision<1)fail();return utf8('myorganizer/v1/record\n'+identityFields.map(f=>x[f]).join('\n'));};
  async function wrapKey(secret,salt,context){
    const ikm=await subtle.importKey('raw',secret,'HKDF',false,['deriveKey']);
    return subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt,info:context},ikm,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  }
  const aes=async key=>subtle.importKey('raw',bytes(key,32),{name:'AES-GCM'},false,['encrypt','decrypt']);
  const params=(nonce,aad)=>({name:'AES-GCM',iv:nonce,additionalData:aad,tagLength:128});
  async function passwordCode(ownerId,password){
    if(!id(ownerId)||typeof password!=='string'||!password)fail();
    const raw=utf8(password);try{
      const material=await subtle.importKey('raw',raw,'PBKDF2',false,['deriveBits']);
      const secret=new Uint8Array(await subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:utf8('myorganizer/v2/account-wrap\n'+ownerId),iterations:600000},material,256));
      try{return 'MO1-'+encode(secret);}finally{secret.fill(0);}
    }finally{raw.fill(0);}
  }
  async function create(ownerId,code){
    if(!id(ownerId))fail();
    const keyId=g.crypto.randomUUID(), key=random(32), secret=code?decode(code.slice(4),32):random(32), salt=random(32), nonce=random(12);
    const context=wrapContext(ownerId,keyId);
    try{
      const k=await wrapKey(secret,salt,context);
      const wrappedKey=encode(new Uint8Array(await subtle.encrypt(params(nonce,context),k,key)));
      return {masterKey:key,recoveryCode:'MO1-'+encode(secret),manifest:{v:1,ownerId,keyId,salt:encode(salt),nonce:encode(nonce),wrappedKey}};
    }catch(e){key.fill(0);throw e;}finally{secret.fill(0);}
  }
  async function recover(ownerId,m,code){
    if(!exact(m,manifestFields)||m.v!==1||m.ownerId!==ownerId||typeof code!=='string'||!code.startsWith('MO1-'))fail();
    const context=wrapContext(ownerId,m.keyId), salt=decode(m.salt,32), nonce=decode(m.nonce,12), wrapped=decode(m.wrappedKey,48);
    const secret=decode(code.slice(4),32);
    try{return new Uint8Array(await subtle.decrypt(params(nonce,context),await wrapKey(secret,salt,context),wrapped));}
    finally{secret.fill(0);}
  }
  async function encryptRecord(key,identity,plaintext){
    if(!exact(identity,identityFields))fail(); const context=recordContext(identity), data=bytes(plaintext);
    if(data.length>MAX)fail();const nonce=random(12);
    try{return {v:1,...identity,nonce:encode(nonce),ciphertext:encode(new Uint8Array(await subtle.encrypt(params(nonce,context),await aes(key),data)))};}
    finally{data.fill(0);}
  }
  async function decryptRecord(key,expected,e){
    if(!exact(expected,identityFields)||!exact(e,envelopeFields)||e.v!==1||!identityFields.every(f=>expected[f]===e[f]))fail();
    return new Uint8Array(await subtle.decrypt(params(decode(e.nonce,12),recordContext(expected)),await aes(key),decode(e.ciphertext,16,MAX+16)));
  }
  g.OrganizerVaultCrypto=Object.freeze({create,recover,passwordCode,encryptRecord,decryptRecord,MAX_PLAINTEXT_BYTES:MAX});
})(globalThis);
