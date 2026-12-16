/* Reject unsafe or unsupported remote HTML instead of silently modifying note content. */
(function(g){
'use strict';
const tags=new Set('DIV P SPAN B I U S STRIKE STRONG EM BR UL OL LI BLOCKQUOTE H1 H2 H3 H4 H5 H6 FONT HR SUB SUP'.split(' '));
const styles=new Set('color background-color font-size font-weight font-style font-family text-align text-decoration text-decoration-line line-height margin-left padding-left'.split(' '));
function validateHTML(html){
 if(typeof html!=='string')throw Error('INVALID_NOTE');
 const t=document.createElement('template');t.innerHTML=html;
 for(const n of t.content.querySelectorAll('*')){
  if(!tags.has(n.tagName)||n.namespaceURI!=='http://www.w3.org/1999/xhtml')throw Error('UNSUPPORTED_NOTE_HTML');
  for(const a of n.attributes){
   if(a.name==='style'){
    for(const item of a.value.split(';').filter(x=>x.trim())){
     const colon=item.indexOf(':');if(colon<1||!styles.has(item.slice(0,colon).trim().toLowerCase())||!/^[a-z0-9\s#(),.%+"'-]+$/i.test(item.slice(colon+1))||/url|expression|javascript|var\s*\(/i.test(item))throw Error('UNSUPPORTED_NOTE_HTML');
    }
   }else if(!['color','size','face','align'].includes(a.name)||!['FONT','DIV','P'].includes(n.tagName)||!/^[a-z0-9\s#(),.%+"'-]+$/i.test(a.value))throw Error('UNSUPPORTED_NOTE_HTML');
  }
 }
}
function validateNote(n){
 validateHTML(n.html??'');
 if(!Array.isArray(n.blocks))throw Error('INVALID_NOTE');
 for(const b of n.blocks){
  if(!b||!['text','quote','check','hr','image','audio'].includes(b.t))throw Error('INVALID_NOTE');
  if(b.t==='text'||b.t==='quote')validateHTML(b.html??'');
  if(b.t==='check'&&typeof b.text!=='string')throw Error('INVALID_NOTE');
  if((b.t==='image'||b.t==='audio')&&(typeof b.id!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(b.id)))throw Error('INVALID_NOTE');
 }
}
g.OrganizerLiveNoteValidation=Object.freeze({validateNote});
})(globalThis);
