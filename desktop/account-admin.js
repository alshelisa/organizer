/* Мой органайзер — stage 4: optional account/session and admin UI. */
(() => {
  'use strict';
  let session=null, candidateCache=null, generation=0, unlocked=false, storage=null, phase='locked', pending=false, chain=Promise.resolve();
  const changes=new EventTarget();
  const emit=()=>changes.dispatchEvent(new Event('change'));
  const validToken=x=>window.OrganizerFirebaseTransport.validToken(x);
  const validId=x=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
  const admin=user=>!!user&&user.active===true&&user.role==='admin';
  const messages={
    NOT_AUTHENTICATED:'Сеанс завершён. Войдите снова.',
    INVALID_CREDENTIALS:'Неверный логин или пароль.',
    ADMIN_REQUIRED:'Недостаточно прав.',
    LOGIN_EXISTS:'Этот логин уже занят.',
    INVALID_LOGIN:'Логин: 3–40 латинских букв, цифр, точек, дефисов или подчёркиваний.',
    INVALID_NAME:'Введите имя (до 80 символов).',
    PASSWORD_POLICY:'Пароль должен содержать не менее 12 символов.',
    USER_NOT_FOUND:'Пользователь не найден.',
    ADMIN_PROTECTED:'Учётную запись Admin блокировать нельзя.',
    RATE_LIMIT:'Слишком много попыток. Повторите позже.',
    TRY_AGAIN:'Сервис занят. Повторите позже.',
    NETWORK:'Нет связи с сервером. Проверьте интернет.',
    STORAGE:'Не удалось сохранить сеанс. Проверьте локальное хранилище.',
    NOT_CONFIGURED:'Сервер учётных записей пока не подключён.',
    INVALID_REQUEST:'Проверьте введённые данные.'
  };
  class ApiError extends Error {constructor(code){super(messages[code]||'Не удалось выполнить действие. Повторите позже.');this.code=code;}}
  const local=()=>['localhost','127.0.0.1','[::1]'].includes(location.hostname||new URL(location.origin).hostname);
  function originOf(value) {
    let url;try{url=new URL(value,location.origin);}catch{throw new ApiError('INVALID_REQUEST');}
    if(url.username||url.password||url.search||url.hash||url.pathname!=='/')throw new ApiError('INVALID_REQUEST');
    if(url.protocol!=='https:'&&!(local()&&url.origin===location.origin))throw new ApiError('INVALID_REQUEST');
    return url.origin;
  }
  function endpoint(){
    const given=window.OrganizerAccountConfig?.serverOrigin;
    return given?originOf(given):local()?location.origin:null;
  }
  function queue(fn){const op=chain.then(fn);chain=op.catch(()=>{});return op;}
  function profile(){return unlocked&&session?.user?{...session.user}:null;}
  function snapshot(){return {profile:profile(),phase,pending,configured:!!endpoint()};}
  function changeState(next){phase=next;emit();}
  function cancelMemory(next){generation++;session=null;candidateCache=null;window.OrganizerFirebaseTransport.clear();changeState(next);}
  async function eraseSaved(){if(storage)try{await queue(()=>storage.remove());}catch{throw new ApiError('STORAGE');}}
  async function invalidate(s){
    if(session!==s)return;
    cancelMemory(unlocked?'signed-out':'locked');pending=false;emit();
    await eraseSaved();
  }
  async function call(s,method,path,body){
    try {return await window.OrganizerFirebaseTransport.call(s,method,path,body);}
    catch(e){if(e.code==='NOT_AUTHENTICATED'&&s.token&&session===s)await invalidate(s);throw new ApiError(e.code||'NETWORK');}
  }
  function verifyUser(u){if(!u?.id||!validId(u.id)||u.active!==true||!['admin','user'].includes(u.role))throw new ApiError('NOT_AUTHENTICATED');return Object.freeze({...u});}
  async function restore(){
    if(!unlocked||!storage||!endpoint()||phase==='checking')return;
    const serial=++generation;
    const mem=session||candidateCache;
    // Clear privileges while the existing bearer is being checked.
    session=null;changeState('checking');
    try {
      const saved=mem||await queue(()=>storage.read());
      if(serial!==generation||!unlocked)return;
      if(!saved){pending=false;changeState('signed-out');return;}
      pending=true;candidateCache=saved;
      if(!validToken(saved.token)||saved.origin!==endpoint()||!Number.isFinite(saved.expiresAt)||saved.expiresAt<=Date.now()){
        await eraseSaved();if(serial===generation){pending=false;candidateCache=null;changeState('signed-out');}return;
      }
      const s={origin:saved.origin,token:saved.token,expiresAt:saved.expiresAt,user:null};
      const data=await call(s,'GET','/v1/me');
      if(serial!==generation||!unlocked)return;
      s.user=verifyUser(data.user);session=s;candidateCache=s;pending=true;changeState('signed-in');
    }catch(e){
      if(serial!==generation||!unlocked)return;
      if(e.code==='NOT_AUTHENTICATED'||e.code==='ADMIN_REQUIRED'){
        try{await eraseSaved();}catch{changeState('storage-error');return;}
        if(serial===generation){pending=false;candidateCache=null;changeState('signed-out');}
      }else changeState(e.code==='NETWORK'?'offline':'storage-error');
    }
  }
  async function signIn(login,password,remember=true){
    if(!unlocked)throw new ApiError('NOT_AUTHENTICATED');
    if(!endpoint())throw new ApiError('NOT_CONFIGURED');
    if(phase==='checking'||pending||session)throw new ApiError('INVALID_REQUEST');
    if(!/^[A-Za-z0-9_.-]{3,40}$/.test(login)||typeof password!=='string'||!password||new TextEncoder().encode(password).length>256)throw new ApiError('INVALID_REQUEST');
    const serial=++generation;changeState('checking');
    let candidate=null;
    try{
      const deviceId=await queue(()=>storage.deviceId());
      if(!validId(deviceId))throw new ApiError('STORAGE');
      const data=await call({origin:endpoint()},'POST','/v1/login',{login,password,deviceId,deviceName:window.OrganizerAccountConfig?.deviceName||'Веб'});
      if(!validToken(data.token)||!Number.isFinite(data.expiresAt)||data.expiresAt<=Date.now())throw new ApiError('NOT_AUTHENTICATED');
      candidate={origin:endpoint(),token:data.token,expiresAt:data.expiresAt,user:null};
      if(serial!==generation||!unlocked)throw new ApiError('NOT_AUTHENTICATED');
      candidate.user=verifyUser((await call(candidate,'GET','/v1/me')).user);
      if(serial!==generation||!unlocked)throw new ApiError('NOT_AUTHENTICATED');
      if(remember){
        try{await queue(async()=>{if(serial!==generation||!unlocked)throw new ApiError('NOT_AUTHENTICATED');await storage.write({origin:candidate.origin,token:candidate.token,expiresAt:candidate.expiresAt});});}
        catch{throw new ApiError('STORAGE');}
      }
      if(serial!==generation||!unlocked)throw new ApiError('NOT_AUTHENTICATED');
      const code=await window.OrganizerVaultCrypto.passwordCode(candidate.user.id,password);
      if(serial!==generation||!unlocked)throw new ApiError('NOT_AUTHENTICATED');
      window.OrganizerPrivateVault.acceptLoginSecret(candidate.user.id,code);
      session=candidate;candidateCache=candidate;pending=true;changeState('signed-in');return profile();
    }catch(e){
      if(candidate)void call(candidate,'POST','/v1/logout').catch(()=>{});
      if(serial===generation){pending=false;candidateCache=null;changeState('signed-out');}
      throw e;
    }
  }
  async function signOut(){
    const mem=session||candidateCache;
    cancelMemory(unlocked?'signed-out':'locked');pending=false;emit();
    let saved;
    try { saved=await queue(async()=>{let r=null;try{r=await storage?.read();}catch{}await storage?.remove();return r;}); }
    catch {changeState('storage-error');throw new ApiError('STORAGE');}
    const old=mem||saved;
    if(old&&validToken(old.token)&&old.origin===endpoint()){
      try{await call(old,'POST','/v1/logout');}
      catch(e){if(e.code!=='NOT_AUTHENTICATED')return {remote:false};}
    }
    return {remote:true};
  }
  const accounts=Object.freeze({
    profile,snapshot,
    subscribe(fn){changes.addEventListener('change',fn);return()=>changes.removeEventListener('change',fn);},
    configureStorage(adapter){if(storage)throw new Error('Account storage already configured');storage=adapter;},
    setUnlocked(value){
      if(unlocked===!!value)return;
      unlocked=!!value;
      if(!unlocked){pending=false;cancelMemory('locked');return;}
      changeState(endpoint()?'signed-out':'not-configured');void restore();
    },
    clear(){this.setUnlocked(false);},
    async forgetForVaultChange(){
      const old=session||candidateCache;cancelMemory(unlocked?'signed-out':'locked');pending=false;emit();await eraseSaved();
      if(old)void call(old,'POST','/v1/logout').catch(()=>{});
    },
    signIn,signOut,refresh:restore,
    // Key-vault API accepts only an encrypted manifest and never exposes the bearer.
    async vaultManifest(manifest){
      const s=session, serial=generation;
      if(!unlocked||!s?.user)throw new ApiError('NOT_AUTHENTICATED');
      if(manifest!==undefined){
        const fields=['v','ownerId','keyId','salt','nonce','wrappedKey'];
        if(!manifest||Object.keys(manifest).length!==fields.length||!fields.every(f=>Object.hasOwn(manifest,f))||manifest.ownerId!==s.user.id)throw new ApiError('INVALID_REQUEST');
      }
      const data=await call(s,manifest===undefined?'GET':'POST','/v1/vault/key',manifest);
      if(!unlocked||session!==s||serial!==generation)throw new ApiError('NOT_AUTHENTICATED');
      if(!Object.hasOwn(data,'manifest')||data.manifest!==null&&data.manifest?.ownerId!==s.user.id)throw new ApiError('INVALID_REQUEST');
      return data.manifest;
    },
    async privateSync(action,body){
      const s=session,serial=generation;
      if(!unlocked||!s?.user||!['push','pull'].includes(action))throw new ApiError('NOT_AUTHENTICATED');
      if(action==='push'&&body?.ownerId!==s.user.id)throw new ApiError('INVALID_REQUEST');
      const result=await call(s,'POST','/v1/private/'+action,body);
      if(!unlocked||session!==s||serial!==generation)throw new ApiError('NOT_AUTHENTICATED');
      return result;
    },
    async adminRequest(action,{id,body}={}){
      const s=session;if(!unlocked||!admin(s?.user))throw new ApiError('ADMIN_REQUIRED');
      const path='/v1/admin/users';
      if(action==='list')return await call(s,'GET',path);
      if(action==='create')return await call(s,'POST',path,body);
      if(!validId(id))throw new ApiError('INVALID_REQUEST');
      if(action==='devices')return await call(s,'GET',path+'/'+id+'/devices');
      if(!['password','status','sessions'].includes(action))throw new ApiError('INVALID_REQUEST');
      const data=await call(s,'PATCH',path+'/'+id+'/'+action,body);
      if(data.reauthenticate&&session===s)await invalidate(s);
      return data;
    }
  });
  window.OrganizerAccounts=accounts;
  window.addEventListener?.('online',()=>{if(unlocked&&pending)void restore();});
  document.addEventListener?.('visibilitychange',()=>{if(!document.hidden&&unlocked&&pending)void restore();});

  function el(tag,cls,text) {
    const node=document.createElement(tag); if(cls) node.className=cls;
    if(text!==undefined) node.textContent=String(text);return node;
  }
  function button(label, fn, cls='org-admin-btn') {
    const b=el('button',cls,label);b.type='button';b.addEventListener('click',fn);return b;
  }
  function input(form,label,name,type='text',options={}) {
    const field=el('label','org-admin-field',label), value=el('input','org-admin-input');
    value.type=type;value.name=name;value.required=true;
    for(const [k,v] of Object.entries(options)) value[k]=v;
    field.append(value);form.append(field);return value;
  }

  class AdminSettings extends HTMLElement {
    connectedCallback() {
      this.unsubscribe=accounts.subscribe(()=>this.reset());
      this.reset();
    }
    disconnectedCallback() {
      this.unsubscribe?.();this.serial=(this.serial||0)+1;this.replaceChildren();
    }
    reset() {
      this.serial=(this.serial||0)+1;this.expanded=false;this.users=[];this.error='';this.notice='';this.busy=false;this.formMode=null;
      this.render();
    }
    render() {
      const p=accounts.profile();
      this.replaceChildren();
      this.hidden=!admin(p);
      if(this.hidden)return;
      const heading=el('div','group','Управление пользователями');
      heading.id='organizer-admin-heading';
      const row=button('Управление пользователями',()=>this.toggle(),'setrow org-admin-setting');
      row.setAttribute('aria-expanded',String(this.expanded));
      const glyph=el('span','org-admin-glyph','♟');glyph.setAttribute('aria-hidden','true');
      row.replaceChildren(glyph,el('span','org-admin-setting-name','Управление пользователями'),el('span','org-admin-chevron',this.expanded?'⌃':'›'));
      this.append(heading,row);
      if(!this.expanded)return;
      const panel=el('div','org-admin-panel');this.append(panel);
      const bar=el('div','org-admin-toolbar');
      bar.append(button('Создать пользователя',()=>{this.formMode={kind:'create'};this.error='';this.notice='';this.render();},'org-admin-btn primary'),
        button('Обновить',()=>this.load()));
      panel.append(bar);
      if(this.error){const e=el('p','org-admin-error',this.error);e.setAttribute('role','alert');panel.append(e);}
      if(this.notice){const n=el('p','org-admin-notice',this.notice);n.setAttribute('role','status');panel.append(n);}
      if(this.busy){const s=el('p','org-admin-notice','Подождите…');s.setAttribute('role','status');panel.append(s);}
      if(this.formMode?.kind==='devices'){
        panel.append(el('h3','','Устройства · '+this.formMode.user.login));
        for(const device of this.formMode.devices||[])panel.append(el('p','org-admin-meta',device.name+' · сеансов: '+device.sessions));
        if(!this.busy&&!this.formMode.devices?.length)panel.append(el('p','org-admin-meta','Нет активных зарегистрированных устройств.'));
        panel.append(button('Назад',()=>{this.formMode=null;this.render();}));
      }else if(this.formMode)this.drawForm(panel);
      else {
        for(const u of this.users) {
          const card=el('article','org-admin-card'), title=el('div','org-admin-user-title');
          title.append(el('strong','',u.displayName),el('span','org-admin-state '+(u.active?'active':'blocked'),u.active?'Активен':'Заблокирован'));
          card.append(title,el('div','org-admin-meta',u.login+(u.role==='admin'?' · Администратор':'')));
          const actions=el('div','org-admin-actions');
          actions.append(button('Сбросить пароль',()=>this.openForm('password',u)),button('Завершить сеансы',()=>this.openForm('sessions',u)),button('Устройства',()=>this.getDevices(u)));
          if(u.role!=='admin') actions.append(button(u.active?'Заблокировать':'Разблокировать',()=>this.openForm('status',u)));
          card.append(actions);panel.append(card);
        }
        if(!this.users.length&&!this.busy&&!this.error) panel.append(el('p','org-admin-notice','Нет пользователей.'));
      }
      if(this.busy)panel.querySelectorAll('button,input').forEach(x=>x.disabled=true);
    }
    toggle() {
      if(this.busy)return;
      this.expanded=!this.expanded;
      this.formMode=null;this.error='';this.notice='';
      if(this.expanded)this.load();else this.render();
    }
    openForm(kind,user){this.formMode={kind,user};this.error='';this.notice='';this.render();}
    drawForm(panel) {
      const mode=this.formMode, u=mode.user;
      const form=el('form','org-admin-form');
      const title=mode.kind==='create'?'Новый пользователь':mode.kind==='password'?'Новый пароль':mode.kind==='sessions'?'Завершить все сеансы?':u.active?'Заблокировать пользователя?':'Разблокировать пользователя?';
      form.append(el('h3','',title));
      if(u)form.append(el('p','org-admin-meta',u.displayName+' · '+u.login));
      let login, name, password, again;
      if(mode.kind==='create'){
        login=input(form,'Логин','login','text',{minLength:3,maxLength:40,pattern:'[A-Za-z0-9_.\\-]{3,40}',autocomplete:'off',autocapitalize:'none',spellcheck:false});
        name=input(form,'Имя пользователя','displayName','text',{maxLength:80,autocomplete:'off'});
      }
      if(mode.kind==='create'||mode.kind==='password'){
        password=input(form,'Пароль','password','password',{minLength:12,maxLength:256,autocomplete:'new-password'});
        again=input(form,'Повторите пароль','confirm','password',{minLength:12,maxLength:256,autocomplete:'new-password'});
        form.append(el('p','org-admin-meta','Не менее 12 символов.'));
      }
      if(mode.kind==='sessions')form.append(el('p','org-admin-meta','Пользователю потребуется войти заново.'));
      if(mode.kind==='status')form.append(el('p','org-admin-meta',u.active?'Существующие сеансы будут завершены. Данные не удаляются.':'Пользователь сможет снова войти в аккаунт.'));
      if(mode.kind==='password'&&u.role==='admin')form.append(el('p','org-admin-meta','После смены пароля Admin потребуется повторный вход.'));
      const validation=el('p','org-admin-error');validation.setAttribute('role','alert');form.append(validation);
      const actions=el('div','org-admin-actions');
      const save=el('button','org-admin-btn primary',mode.kind==='create'?'Создать':mode.kind==='password'?'Сохранить':u?.active&&mode.kind==='status'?'Заблокировать':mode.kind==='sessions'?'Завершить':'Разблокировать');
      save.type='submit';
      actions.append(button('Отмена',()=>{this.formMode=null;this.error='';this.render();}),save);
      form.append(actions);panel.append(form);
      form.addEventListener('submit',e=>{
        e.preventDefault();if(this.busy)return;
        if(password&&(password.value!==again.value||new TextEncoder().encode(password.value).length>256)){
          validation.textContent=password.value!==again.value?'Пароли не совпадают.':'Пароль слишком длинный.';return;
        }
        if(name&&!name.value.trim()){validation.textContent='Введите имя пользователя.';return;}
        let body=mode.kind==='create'?{login:login.value,displayName:name.value.trim(),password:password.value}:
          mode.kind==='password'?{password:password.value}:mode.kind==='status'?{active:!u.active}:{};
        if(password){password.value='';again.value='';}
        this.mutate(mode.kind,u?.id,body);
      });
    }
    async getDevices(user){
      if(this.busy)return;const serial=++this.serial;this.formMode={kind:'devices',user,devices:[]};this.busy=true;this.error='';this.render();
      try{const r=await accounts.adminRequest('devices',{id:user.id});if(serial===this.serial)this.formMode.devices=r.devices||[];}
      catch(e){if(serial===this.serial)this.error=e.message;}finally{if(serial===this.serial){this.busy=false;this.render();}}
    }
    async load() {
      if(this.busy||!admin(accounts.profile()))return;
      const serial=++this.serial;this.busy=true;this.error='';this.render();
      try{const result=await accounts.adminRequest('list');if(serial!==this.serial)return;this.users=Array.isArray(result.users)?result.users:[];}
      catch(e){if(serial===this.serial)this.error=e.message;}
      finally{if(serial===this.serial){this.busy=false;this.render();}}
    }
    async mutate(action,id,body) {
      if(this.busy)return;
      const serial=++this.serial;this.busy=true;this.error='';this.notice='';this.render();
      try{
        await accounts.adminRequest(action,{id,body});
        if(serial!==this.serial)return;
        this.formMode=null;this.busy=false;
        this.notice=action==='create'?'Пользователь создан.':action==='password'?'Пароль обновлён.':action==='sessions'?'Сеансы завершены.':'Статус обновлён.';
        await this.load();
      }catch(e){if(serial===this.serial){this.error=e.message;this.busy=false;this.render();}}
    }
  }
  class AdminNav extends HTMLElement {
    connectedCallback(){this.unsubscribe=accounts.subscribe(()=>this.render());this.render();}
    disconnectedCallback(){this.unsubscribe?.();}
    render(){this.replaceChildren();this.hidden=!admin(accounts.profile());if(!this.hidden)this.append(button('Управление пользователями',()=>document.querySelector('organizer-admin-settings:not([hidden])')?.scrollIntoView({block:'start',behavior:'smooth'}),'org-admin-nav-button'));}
  }

  class AccountSettings extends HTMLElement {
    connectedCallback(){this.unsubscribe=accounts.subscribe(()=>this.render());this.open=false;this.error='';this.notice='';this.busy=false;this.render();}
    disconnectedCallback(){this.unsubscribe?.();this.replaceChildren();}
    render(){
      const state=accounts.snapshot(),user=state.profile;
      this.replaceChildren();this.hidden=state.phase==='locked';if(this.hidden)return;
      const heading=el('div','group','Учётная запись');heading.id='organizer-account-heading';
      const label=user?user.displayName:state.pending?'Учётная запись':'Войти в аккаунт';
      const row=button(label,()=>{this.open=!this.open;this.error='';this.render();},'setrow org-admin-setting');
      row.setAttribute('aria-expanded',String(this.open));
      const copy=el('div','org-account-row-copy');copy.append(el('div','',label),el('span','org-admin-meta',
        user?'Вход выполнен':state.phase==='checking'?'Проверяем сеанс…':state.phase==='offline'?'Нет связи с сервером':'Локальный режим'));
      row.replaceChildren(copy,el('span','org-admin-chevron',this.open?'⌃':'›'));
      this.append(heading,row);
      if(!this.open)return;
      const panel=el('div','org-admin-panel');this.append(panel);
      if(this.error){const e=el('p','org-admin-error',this.error);e.setAttribute('role','alert');panel.append(e);}
      if(this.notice){const n=el('p','org-admin-notice',this.notice);n.setAttribute('role','status');panel.append(n);}
      if(!state.configured){panel.append(el('p','org-admin-meta','Сервер учётных записей пока не подключён. Локальные данные и общие задачи доступны как раньше.'));return;}
      if(state.phase==='checking'){panel.append(el('p','org-admin-notice','Проверяем учётную запись…'));return;}
      if(user||state.pending||state.phase==='storage-error'){
        if(user){panel.append(el('p','org-admin-meta','Логин: '+user.login),el('p','org-admin-meta',user.role==='admin'?'Администратор':'Пользователь'));}
        else panel.append(el('p','org-admin-meta','Сохранённый сеанс пока не подтверждён. Локальные данные доступны.'));
        if(!user)panel.append(button('Повторить подключение',()=>accounts.refresh()));
        const action=button('Выйти из аккаунта',()=>{this.askLogout=true;this.render();},'org-admin-btn');
        if(this.askLogout){
          panel.append(el('p','org-admin-meta','Выход не удалит локальные записи и не нарушит связь общих задач.'),
            button('Отмена',()=>{this.askLogout=false;this.render();}),
            button('Выйти',()=>this.doLogout(),'org-admin-btn primary'));
        }else panel.append(action);
        return;
      }
      const form=el('form','org-admin-form');
      const login=input(form,'Логин','login','text',{minLength:3,maxLength:40,autocomplete:'username',autocapitalize:'none',spellcheck:false});
      const password=input(form,'Пароль','password','password',{maxLength:256,autocomplete:'current-password'});
      const remember=el('label','org-account-remember');
      const c=el('input','');c.type='checkbox';c.name='remember';c.checked=true;
      remember.append(c,el('span','','Запомнить вход'));form.append(remember);
      const b=el('button','org-admin-btn primary',this.busy?'Подождите…':'Войти');b.type='submit';b.disabled=this.busy;form.append(b);
      panel.append(form,el('p','org-admin-meta','Без аккаунта можно продолжать пользоваться органайзером.'));
      form.addEventListener('submit',async e=>{
        e.preventDefault();if(this.busy)return;
        const l=login.value,p=password.value,keep=c.checked;password.value='';
        this.busy=true;this.error='';this.notice='';
        try{await accounts.signIn(l,p,keep);}
        catch(e){this.error=e.message;}
        finally{this.busy=false;this.render();}
      });
    }
    async doLogout(){if(this.busy)return;this.busy=true;this.error='';this.askLogout=false;
      try{const r=await accounts.signOut();this.notice=r.remote?'Вы вышли из аккаунта.':'Выход выполнен на этом устройстве. Серверный сеанс не удалось завершить.';}
      catch(e){this.error=e.message;}
      finally{this.busy=false;this.render();}
    }
  }
  class AccountNav extends HTMLElement {
    connectedCallback(){this.replaceChildren(button('Учётная запись',()=>document.querySelector('organizer-account-settings')?.scrollIntoView({block:'start',behavior:'smooth'}),'org-admin-nav-button'));}
  }
  customElements.define('organizer-admin-settings',AdminSettings);
  customElements.define('organizer-admin-nav',AdminNav);
  customElements.define('organizer-account-settings',AccountSettings);
  customElements.define('organizer-account-nav',AccountNav);
})();
