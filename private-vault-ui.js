(function(g){
'use strict';
const vault=g.OrganizerPrivateVault,accounts=g.OrganizerAccounts;
const el=(tag,text,cls)=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e;};
class PrivateVaultSettings extends HTMLElement{
 connectedCallback(){this.offA=accounts.subscribe(()=>this.render());this.offV=vault.subscribe(()=>this.render());this.render();}
 disconnectedCallback(){this.offA?.();this.offV?.();}
 render(){
  this.hidden=!accounts.profile();this.replaceChildren();if(this.hidden)return;
  const s=vault.syncState();const status={paused:'Ожидание подключения',preparing:'Подготовка данных…',syncing:'Синхронизация…',ready:s.blocked?'Часть записей ожидает обработки':'Синхронизация включена',retry:'Повторная попытка автоматически',offline:'Нет интернета',attention:'Требуется действие',locked:'Приложение заблокировано'}[s.phase]||'Подключение…';
  const box=el('div',undefined,'org-admin-panel');box.append(el('strong','Синхронизация личных данных'),el('p',status,'org-admin-notice'));
  if(s.lastSuccess)box.append(el('p','Последний успешный обмен: '+new Date(s.lastSuccess).toLocaleString('ru-RU')));
  if(s.code==='LOGIN_AGAIN')box.append(el('p','После обновления выйдите из аккаунта и войдите снова. Локальные данные сохранятся.'));
  if(s.code==='LEGACY_KEY')box.append(el('p','Ранее создан ключ другого типа. Данные сохранены; обратитесь за переносом ключа.'));
  if(s.code==='OTHER_ACCOUNT')box.append(el('p','Данные уже привязаны к другому аккаунту. Автоматический перенос остановлен.'));
  if(s.code&&!['LOGIN_AGAIN','LEGACY_KEY','OTHER_ACCOUNT'].includes(s.code))box.append(el('p','Код состояния: '+s.code));
  this.append(box);
 }
}
customElements.define('organizer-private-vault',PrivateVaultSettings);
})(globalThis);
