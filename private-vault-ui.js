(function(g){
  'use strict';
  const vault=g.OrganizerPrivateVault,accounts=g.OrganizerAccounts;
  const labels={OTHER_ACCOUNT:'Данные этого устройства уже привязаны к другому аккаунту. Перенос остановлен.',CODE_MISMATCH:'Введённый код не совпадает.',MISSING_ATTACHMENT:'Не найдено одно из вложений. Копия не создана. Исходные данные сохранены.',SNAPSHOT_TOO_LARGE:'Копия превышает допустимый размер. Исходные данные сохранены.',STORAGE:'Не удалось сохранить копию.',SESSION_CHANGED:'Аккаунт или состояние блокировки изменилось.'};
  function el(tag,text,cls){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;}
  class PrivateVaultSettings extends HTMLElement{
    connectedCallback(){this.owner=null;this.opened=false;this.mode='';this.msg='';this.code='';this.working=false;this.off=accounts.subscribe(()=>this.change());this.change();}
    disconnectedCallback(){this.off?.();this.clear();this.owner=null;}
    clear(){this.code='';this.mode='';this.msg='';this.opened=false;this.serial=(this.serial||0)+1;vault.dropDraft();}
    change(){const owner=accounts.profile()?.id;if(owner!==this.owner){this.clear();this.owner=owner;this.working=false;this.render();}}
    async run(fn){if(this.working)return;const serial=this.serial;this.working=true;this.msg='';this.render();
      try{await fn(serial);}catch(e){if(serial===this.serial)this.msg=labels[e?.code||e?.message]||'Не удалось выполнить действие. Проверьте код, сеть и свободное место. Исходные данные не изменены.';}
      finally{if(serial===this.serial){this.working=false;this.render();}}
    }
    render(){
      this.hidden=!this.owner;if(this.hidden){this.replaceChildren();return;}
      const box=el('div',undefined,'org-admin-panel');
      const button=(title,action,primary=false)=>{const b=el('button',title,'org-admin-btn'+(primary?' primary':''));b.type='button';b.disabled=this.working;b.addEventListener('click',action);return b;};
      const row=el('button','Шифрование и перенос личных данных','org-admin-setting');row.type='button';row.disabled=this.working;
      row.addEventListener('click',()=>{if(this.opened){this.clear();this.render();}else{this.opened=true;this.run(async serial=>{const mode=await vault.status();if(serial===this.serial)this.mode=mode;});}});
      this.replaceChildren(row);if(!this.opened)return;
      this.append(box);if(this.working)box.append(el('p','Выполняется проверка…','org-admin-notice'));
      if(this.msg)box.append(el('p',this.msg,'org-admin-notice'));
      if(this.mode==='new'){
        box.append(el('p','Создайте отдельный код восстановления. Он нужен на новом устройстве и не сбрасывается вместе с паролем аккаунта.'));
        box.append(button('Создать код',()=>this.run(async serial=>{const code=await vault.prepare();if(serial===this.serial){this.code=code;this.mode='confirm';}}),true));
      }
      if(this.mode==='confirm'){
        const code=el('code',this.code,'org-vault-code');
        box.append(el('p','Сохраните этот код в безопасном месте. Без него восстановить облачные данные при потере всех устройств невозможно.'),code);
        const input=el('input',undefined,'org-admin-input');input.type='password';input.autocomplete='off';input.placeholder='Повторите сохранённый код';input.setAttribute('aria-label','Повторите сохранённый код');
        box.append(input,button('Подтвердить сохранение',()=>{const value=input.value;input.value='';this.run(async serial=>{await vault.commit(value);if(serial===this.serial){this.code='';this.mode='ready';}});},true));
      }
      if(this.mode==='recover'){
        box.append(el('p','Введите код восстановления с устройства, где был создан ключ.'));
        const input=el('input',undefined,'org-admin-input');input.type='password';input.autocomplete='off';input.placeholder='Код восстановления';input.setAttribute('aria-label','Код восстановления');
        box.append(input,button('Восстановить ключ',()=>{const value=input.value;input.value='';this.run(async serial=>{await vault.recover(value);if(serial===this.serial)this.mode='ready';});},true));
      }
      if(this.mode==='ready'){
        box.append(el('p','Ключ готов. Будет создана проверенная локальная зашифрованная копия личных записей. Общие задачи не затрагиваются.'));
        box.append(el('p','Аккаунт: '+(accounts.profile()?.displayName||'')));
        const label=el('label',undefined,'org-account-remember'),cb=el('input');cb.type='checkbox';label.append(cb,el('span','Это мои личные данные, подтверждаю привязку к этому аккаунту.'));
        const go=button('Подготовить личные данные',()=>{if(cb.checked)this.run(async serial=>{const r=await vault.stage(true);if(serial===this.serial)this.msg='Копия проверена: пароли '+r.passwords+', заметки '+r.notes+', задачи '+r.tasks+', вложения '+r.attachments+'. Исходные данные сохранены.';});},true);
        box.append(button('Тест: обмен подготовленной копией',()=>this.run(async serial=>{await vault.startPreparedSync(true);if(serial===this.serial)this.msg='Автоматический обмен подготовленной защищённой копией запущен. Исходные записи пока не изменяются.';})));
        box.append(button('Тест: включить автоматический обмен личными записями',()=>{if(!confirm('Только для отдельной тестовой копии приложения. Полученные записи будут применены локально. Продолжить?'))return;this.run(async serial=>{await vault.startLive(true);if(serial===this.serial)this.msg='Тестовый автоматический обмен включён.';});}));
        box.append(button('Приостановить тестовый обмен',()=>this.run(async serial=>{await vault.pauseLive();if(serial===this.serial)this.msg='Обмен приостановлен.';})));
        box.append(button('Проверить статус обмена',()=>{const s=vault.syncState();this.msg='Состояние: '+({ready:'готово',syncing:'обмен',paused:'приостановлено',retry:'ожидание повторной попытки',offline:'нет связи',locked:'заблокировано'}[s.phase]||s.phase)+(s.pending!==undefined?' · очередь: '+s.pending:'');this.render();}));
        go.disabled=true;cb.addEventListener('change',()=>go.disabled=this.working||!cb.checked);box.append(label,go);
      }
    }
  }
  customElements.define('organizer-private-vault',PrivateVaultSettings);
})(globalThis);
