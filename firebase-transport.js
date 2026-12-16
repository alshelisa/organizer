/* Firebase private sync transport. Nothing here touches the legacy shared-task Firebase. */
(() => {
'use strict';
const config=window.OrganizerPrivateFirebase;
const root='projects/'+config.projectId+'/databases/(default)/documents';
const base='https://firestore.googleapis.com/v1/'+root;
const auth='https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key='+config.apiKey;
const refresh='https://securetoken.googleapis.com/v1/token?key='+config.apiKey;
const keys=['v','ownerId','keyId','recordId','revision','mutationId','nonce','ciphertext'];
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s);
const validToken=s=>typeof s==='string'&&s.length>=40&&s.length<=4096&&/^[A-Za-z0-9_.~-]+$/.test(s);
const fail=(code)=>Object.assign(new Error(code),{code});
const tokens=new Map();
const canonical=e=>JSON.stringify(Object.fromEntries(keys.map(k=>[k,e[k]])));
async function digest(e){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(e))))).map(x=>x.toString(16).padStart(2,'0')).join('');}
async function req(url,method,body,idToken,form=false){
 const control=new AbortController(), timeout=setTimeout(()=>control.abort(),15000);
 try{
  const headers={...(idToken?{Authorization:'Bearer '+idToken}:{}),...(body!==undefined?{'Content-Type':form?'application/x-www-form-urlencoded':'application/json'}:{})};
  let response;try{response=await fetch(url,{method,headers,body:body===undefined?undefined:form?body:JSON.stringify(body),credentials:'omit',redirect:'error',cache:'no-store',signal:control.signal});}catch{throw fail('NETWORK');}
  let value;try{value=await response.json();}catch{throw fail('NETWORK');}
  if(!response.ok){const e=fail(value.error?.status||value.error?.message||'NETWORK');e.http=response.status;throw e;}
  return value;
 }finally{clearTimeout(timeout);}
}
async function identity(uid){const hashed=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(uid)))).map(x=>x.toString(16).padStart(2,'0')).join('');const user=config.users[hashed];if(!user)throw fail('NOT_AUTHENTICATED');return user;}
async function ticket(token){
 if(!validToken(token))throw fail('NOT_AUTHENTICATED');
 const existing=tokens.get(token);if(existing&&existing.until>Date.now()+60000)return existing;
 let a;try{a=await req(refresh,'POST',new URLSearchParams({grant_type:'refresh_token',refresh_token:token}).toString(),null,true);}catch(e){if([400,401,403].includes(e.http))throw fail('NOT_AUTHENTICATED');throw e;}
 const uid=a.user_id;await identity(uid);
 const t={uid,idToken:a.id_token,until:Date.now()+Number(a.expires_in)*1000};tokens.set(token,t);return t;
}
function mkFields(d){return Object.fromEntries(Object.entries(d).map(([k,v])=>[k,typeof v==='number'?{integerValue:String(v)}:{stringValue:v}]));}
function plain(d){return d?Object.fromEntries(Object.entries(d.fields||{}).map(([k,v])=>[k,v.integerValue!==undefined?Number(v.integerValue):v.stringValue])):null;}
const scope=t=>'privateUsers/'+t.uid;
async function get(t,path){
 try{return await req(base+'/'+scope(t)+'/'+path,'GET',undefined,t.idToken);}
 catch(e){if(e.http===404)return null;throw e;}
}
const write=(t,path,data,old)=>({update:{name:root+'/'+scope(t)+'/'+path,fields:mkFields(data)},currentDocument:old?{updateTime:old.updateTime}:{exists:false}});
async function commit(t,writes){return req(base+':commit','POST',{writes},t.idToken);}
const contention=e=>[409,412].includes(e.http)||['ABORTED','ALREADY_EXISTS','FAILED_PRECONDITION'].includes(e.code);
function envelope(d){return Object.fromEntries(keys.map(k=>[k,d[k]]));}
async function manifest(t,method,body){
 const current=await get(t,'meta/key');
 if(method==='GET')return {manifest:plain(current)};
 if(!body||body.ownerId!==(await identity(t.uid)).id)throw fail('INVALID_REQUEST');
 if(current){const saved=plain(current);if(Object.keys(body).every(k=>body[k]===saved[k]))return {manifest:saved};throw fail('VAULT_KEY_EXISTS');}
 try{await commit(t,[write(t,'meta/key',body,null)]);return {manifest:body};}catch(e){if(!contention(e)&&e.http!==403)throw e;const saved=plain(await get(t,'meta/key'));if(saved&&Object.keys(body).every(k=>body[k]===saved[k]))return {manifest:saved};throw fail('VAULT_KEY_EXISTS');}
}
async function push(t,e){
 if(!e||e.ownerId!==(await identity(t.uid)).id||!uuid(e.recordId)||!uuid(e.mutationId)||!Number.isSafeInteger(e.revision)||e.revision<1||e.v!==1||Object.keys(e).length!==keys.length||!keys.every(k=>Object.hasOwn(e,k)))throw fail('INVALID_ENVELOPE');
 const hash=await digest(e);
 for(let attempt=0;attempt<5;attempt++){
  const [key,seen,record,state]=await Promise.all([get(t,'meta/key'),get(t,'receipts/'+e.mutationId),get(t,'records/'+e.recordId),get(t,'meta/state')]);
  if(!key||plain(key).keyId!==e.keyId)throw fail('NO_VAULT_KEY');
  const rc=plain(seen);if(rc){if(rc.digest!==hash)throw fail('MUTATION_REUSED');return {status:'accepted',recordId:rc.recordId,revision:rc.revision,seq:rc.seq,replayed:true};}
  const old=plain(record),rev=old?.revision??0;
  if(e.revision!==rev+1)return {status:'conflict',recordId:e.recordId,revision:rev,seq:old?.seq??0,envelope:old?envelope(old):null};
  const seq=(plain(state)?.seq??0)+1;
  if(seq>200000)throw fail('PRIVATE_QUOTA');
  try{
   await commit(t,[write(t,'meta/state',{seq,recordId:e.recordId,mutationId:e.mutationId},state),write(t,'records/'+e.recordId,{...e,seq},record),write(t,'receipts/'+e.mutationId,{recordId:e.recordId,revision:e.revision,seq,digest:hash},null)]);
   return {status:'accepted',recordId:e.recordId,revision:e.revision,seq,replayed:false};
  }catch(err){if(!contention(err)&&err.http!==403)throw err;}
 }
 throw fail('TRY_AGAIN');
}
async function pull(t,after){
 if(!Number.isSafeInteger(after)||after<0)throw fail('INVALID_CURSOR');
 if(!await get(t,'meta/key'))throw fail('NO_VAULT_KEY');
 const highest=plain(await get(t,'meta/state'))?.seq??0;
 if(after>highest)throw fail('CURSOR_AHEAD');
 if(after===highest)return {items:[],next:highest,more:false};
 const q={structuredQuery:{from:[{collectionId:'records'}],where:{compositeFilter:{op:'AND',filters:[{fieldFilter:{field:{fieldPath:'seq'},op:'GREATER_THAN',value:{integerValue:String(after)}}},{fieldFilter:{field:{fieldPath:'seq'},op:'LESS_THAN_OR_EQUAL',value:{integerValue:String(highest)}}}]}},orderBy:[{field:{fieldPath:'seq'},direction:'ASCENDING'}],limit:2}};
 const rows=await req(base+'/'+scope(t)+':runQuery','POST',q,t.idToken);
 const docs=rows.filter(r=>r.document).map(r=>plain(r.document));
 const next=docs.length?docs.at(-1).seq:highest;
 return {items:docs.map(d=>({seq:d.seq,envelope:envelope(d)})),next,more:next<highest};
}
async function call(s,method,path,body){
 if(path==='/v1/login'){
  const login=String(body.login).toLowerCase();
  if(!Object.values(config.users).some(u=>u.login.toLowerCase()===login))throw fail('INVALID_CREDENTIALS');
  let a;try{a=await req(auth,'POST',{email:login+'@organizer.invalid',password:body.password,returnSecureToken:true});}catch(e){if(e.http===400||e.http===401)throw fail('INVALID_CREDENTIALS');throw e;}
  await identity(a.localId);if(!validToken(a.refreshToken))throw fail('NOT_AUTHENTICATED');
  tokens.set(a.refreshToken,{uid:a.localId,idToken:a.idToken,until:Date.now()+Number(a.expiresIn)*1000});
  return {token:a.refreshToken,expiresAt:Date.now()+365*86400000};
 }
 if(path==='/v1/logout'){tokens.delete(s.token);return {};}
 const t=await ticket(s.token);
 if(path==='/v1/me')return {user:await identity(t.uid)};
 if(path==='/v1/vault/key')return manifest(t,method,body);
 if(path==='/v1/private/push')return push(t,body);
 if(path==='/v1/private/pull')return pull(t,body.after);
 throw fail('ADMIN_REQUIRED');
}
window.OrganizerFirebaseTransport=Object.freeze({call,validToken,clear(){tokens.clear();}});
})();
