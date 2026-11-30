"use strict";
/* GitHub storage, one repository.
   Default branch (GitHub Pages): app files + users.json (token and data key, encrypted with each user's password
   plus the company code, which is never uploaded).
   Branch "data": data.json, encrypted with the data key. Saving there does not rebuild the web page. */
const BRANCH='data', API='https://api.github.com', SKEY='fsStore.session', CKEY='fsStore.cache', CODEKEY='fsStore.code', ITER=600000;
let session=null, sha=null, base=null, dirty=false, busy=false, pulling=false;
function me(){return session?.id||''}
const store={get:k=>{try{return JSON.parse(localStorage.getItem(k))}catch(e){return null}},set:(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}},del:k=>{try{localStorage.removeItem(k)}catch(e){}}};

/* Strip characters that could inject markup from anything loaded from the repo or a backup. */
function clean(v,key){
 if(typeof v==='string'){v=v.replace(/[<>]/g,'');return/^(id|lotId|supplierId|type|date|needBy|dateOrder|deliver|received|expiry|ts)$/.test(key)||(key==='no'&&v.startsWith('FSPO'))?v.replace(/[^\w\-:.+]/g,''):v}
 if(Array.isArray(v))return v.map(x=>clean(x,key));
 if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).map(([k,x])=>[k.replace(/[<>]/g,''),clean(x,k)]));
 return v;
}

/* ---------- encoding and encryption ---------- */
const b64=buf=>{const a=new Uint8Array(buf);let s='';for(let i=0;i<a.length;i+=32768)s+=String.fromCharCode(...a.subarray(i,i+32768));return btoa(s)};
const unb64=s=>Uint8Array.from(atob(s.replace(/\s/g,'')),c=>c.charCodeAt(0));
const enc64=t=>b64(new TextEncoder().encode(t)), dec64=s=>new TextDecoder().decode(unb64(s));
async function aesKey(pass,salt){const m=await crypto.subtle.importKey('raw',new TextEncoder().encode(pass),'PBKDF2',false,['deriveKey']);
 return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:ITER,hash:'SHA-256'},m,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])}
async function seal(text,pass){const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
 const data=await crypto.subtle.encrypt({name:'AES-GCM',iv},await aesKey(pass,salt),new TextEncoder().encode(text));return{salt:b64(salt),iv:b64(iv),data:b64(data)}}
async function open_(u,pass){return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(u.iv)},await aesKey(pass,unb64(u.salt)),unb64(u.data)))}

/* ---------- company code: 100 random bits, kept on each device ---------- */
const ABC='0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const newCode=()=>[...crypto.getRandomValues(new Uint8Array(20))].map(b=>ABC[b&31]).join('').replace(/(.{5})(?=.)/g,'$1-');
const normCode=c=>String(c||'').toUpperCase().replace(/O/g,'0').replace(/[IL]/g,'1').replace(/[^0-9A-Z]/g,'');
const secret=(pass,code)=>code?pass+'|'+normCode(code):pass;
const showCode=code=>confirm(`COMPANY CODE\n\n${code}\n\nWrite it down and keep it private. Every other phone and computer needs it once. Then press OK.`);

/* ---------- GitHub API ---------- */
async function gh(path,token,opt={}){
 const headers={Accept:opt.accept||'application/vnd.github+json'};if(token)headers.Authorization='Bearer '+token;
 const r=await fetch(API+path,{method:opt.method||'GET',headers,body:opt.body&&JSON.stringify(opt.body),cache:'no-store'});
 if(!r.ok){const j=await r.json().catch(()=>({}));const e=new Error(`GitHub ${r.status}: ${j.message||r.statusText}`);e.status=r.status;throw e}
 return r.json();
}
const repoPath=c=>`/repos/${c.owner}/${c.repo}`;
const dataPath=()=>repoPath(session)+'/contents/data.json';
async function remoteSha(){return(await gh(dataPath()+'?ref='+BRANCH,session.token,{accept:'application/vnd.github.object+json'})).sha}
const newKey=()=>b64(crypto.getRandomValues(new Uint8Array(32)));
const rawKey=k=>crypto.subtle.importKey('raw',unb64(k),'AES-GCM',false,['encrypt','decrypt']);
async function lockData(text){const iv=crypto.getRandomValues(new Uint8Array(12));
 return JSON.stringify({v:1,iv:b64(iv),data:b64(await crypto.subtle.encrypt({name:'AES-GCM',iv},await rawKey(session.key),new TextEncoder().encode(text)))})}
async function unlockData(file){const f=JSON.parse(file);
 for(const k of [session.key,session.oldKey]){if(!k)continue;try{return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(f.iv)},await rawKey(k),unb64(f.data)))}catch(e){}}
 const e=new Error('The data key has changed. Sign out and sign in again.');e.status=401;throw e}
async function readBlob(s){return unlockData(dec64((await gh(repoPath(session)+'/git/blobs/'+s,session.token)).content))}
async function put(text){
 const body={message:`Data update by ${me()}`,content:enc64(await lockData(text)),branch:BRANCH};if(sha)body.sha=sha;
 const r=await gh(dataPath(),session.token,{method:'PUT',body});sha=r.content.sha;
}
function accept(text,newSha){DB=clean(Object.assign(blank(),JSON.parse(text)));sha=newSha;base=JSON.stringify(DB);store.set(CKEY,{sha,db:DB})}

/* ---------- saving ---------- */
function showBusy(msg,failed){$('#busyMsg').textContent=msg;$('#busyBtns').hidden=!failed;const d=$('#busy');if(d.open)d.close();d.showModal()}
const hideBusy=()=>$('#busy').close();
$('#busy').addEventListener('cancel',e=>e.preventDefault());
/* Several save() calls in one action become one commit. */
function save(){if(!session)return false;dirty=true;if(!busy){busy=true;showBusy('Saving to GitHub…');setTimeout(flush,0)}return true}
async function flush(){
 try{
  while(dirty){dirty=false;const text=JSON.stringify(DB);await put(text);base=text;store.set(CKEY,{sha,db:DB})}
  busy=false;hideBusy();
 }catch(e){
  dirty=true;
  if(e.status===409||e.status===422){
   try{const s=await remoteSha(),t=await readBlob(s),mine=JSON.stringify(DB);dirty=false;busy=false;hideBusy();
    if(t===mine){sha=s;base=t;return}
    accept(t,s);reset();alert('NOT SAVED: another device saved first. The latest data is now shown. Please check it and do your last action again.');return}catch(x){e=x}
  }
  showBusy(`NOT SAVED. ${e.status===401||e.status===403?'GitHub refused access (token expired or limit reached). Ask the admin. ':'Check the internet connection. '}(${e.message})`,true);
 }
}
function reset(){draft=null;recvPO='';if($('#dlg').open)closeModal();if($('#scanDlg').open)$('#scanDlg').close();render()}
$('#busyRetry').onclick=()=>{showBusy('Saving to GitHub…');dirty=true;flush()};
$('#busyDrop').onclick=()=>{if(!confirm('Discard the change that was not saved?'))return;dirty=false;busy=false;hideBusy();if(base)DB=JSON.parse(base);reset();pull()};
window.addEventListener('beforeunload',e=>{if(dirty||busy){e.preventDefault();e.returnValue=''}});

/* ---------- refreshing ---------- */
function userIsWorking(){
 const a=document.activeElement;
 return busy||draft||$('#dlg').open||$('#scanDlg').open||(a&&/^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName))||$$('.rl input, #dono').some(i=>i.type==='checkbox'?i.checked:i.value);
}
async function pull(manual){
 if(!session||pulling||(!manual&&userIsWorking()))return;
 if(manual&&(busy||draft))return toast('Finish or cancel the current entry first');
 pulling=true;
 try{const s=await remoteSha();
  if(s!==sha){const t=await readBlob(s);if(manual?!busy:!userIsWorking()){accept(t,s);render()}}
  if(manual)toast('Data is up to date');
 }catch(e){if(manual||e.status===401)toast('Could not refresh: '+e.message)}finally{pulling=false}
}
setInterval(()=>document.visibilityState==='visible'&&pull(),60000);
document.addEventListener('visibilitychange',()=>document.visibilityState==='visible'&&pull());
window.addEventListener('focus',()=>pull());
$('#nav').addEventListener('click',()=>setTimeout(pull,0));
$('#bSync').onclick=()=>pull(true);

/* ---------- users.json ---------- */
function guessRepo(){const h=location.hostname;if(!h.endsWith('.github.io'))return{owner:'',repo:''};return{owner:h.split('.')[0],repo:location.pathname.split('/').filter(Boolean)[0]||h}}
/* returns null only when the file truly does not exist */
async function loadUsers(){
 const g=guessRepo();
 if(g.owner){try{return JSON.parse(dec64((await gh(repoPath(g)+'/contents/users.json')).content))}catch(e){/* rate limit or not yet found: use the published file */}}
 const r=await fetch('users.json?t='+Date.now(),{cache:'no-store'});if(r.status===404)return null;if(!r.ok)throw new Error('Cannot read users.json ('+r.status+')');return r.json();
}
async function writeUsers(cfg,token,message){
 const p=repoPath(cfg)+'/contents/users.json';let s;
 try{s=(await gh(p,token)).sha}catch(e){if(e.status!==404)throw e}
 await gh(p,token,{method:'PUT',body:{message,content:enc64(JSON.stringify(cfg,null,1)),...(s&&{sha:s})}});
}
const freshUsers=async(cfg,token)=>JSON.parse(dec64((await gh(repoPath(cfg)+'/contents/users.json',token)).content));

/* ---------- screens ---------- */
function screen(html){$('#nav').innerHTML='';$('#main').innerHTML=html;['bSync','bUsers','bBackup','bRestore','bOut'].forEach(i=>$('#'+i).hidden=true);$('#who').textContent=''}
const field=(id,label,type='text',val='',attr='')=>`<label for="${id}">${label}</label><input id="${id}" type="${type}" value="${esc(val)}" autocomplete="${type==='password'?'off':'on'}" autocapitalize="none" spellcheck="false" ${attr}>`;
const val=id=>$('#'+id).value.trim();
const PIN=/^\d{8}$/, PINATTR='inputmode="numeric" maxlength="8"';
const checkPass=p=>{if(!PIN.test(p))throw new Error('Password must be exactly 8 digits (numbers only).')};
async function guarded(btn,fn){const msg=$('#msg')||$('#umsg');btn.disabled=true;msg.textContent='Please wait…';try{await fn();msg.textContent=''}catch(e){msg.textContent=e.message}finally{btn.disabled=false}}

/* Each user entry is the token and data key, locked with that user's password and the company code. */
const sealFor=async(pass,extra)=>({...await seal(JSON.stringify({t:session.token,k:session.key,...extra}),secret(pass,session.code)),pin:PIN.test(pass),c:!!session.code});
async function ensureBranch(c,token){
 try{await gh(repoPath(c)+'/git/ref/heads/'+BRANCH,token);return}catch(e){if(e.status!==404)throw e}
 const main=(await gh(repoPath(c),token)).default_branch;
 const head=(await gh(repoPath(c)+'/git/ref/heads/'+main,token)).object.sha;
 await gh(repoPath(c)+'/git/refs',token,{method:'POST',body:{ref:'refs/heads/'+BRANCH,sha:head}});
}
function setupScreen(){
 const g=guessRepo();
 screen(`<div class="card" style="max-width:480px;margin:auto"><h2>First-time setup (admin only)</h2>
 ${field('so','GitHub username',undefined,g.owner)}${field('sr','Repository name',undefined,g.repo)}
 ${field('su','Admin ID')}${field('sp','Admin password (8 digits)','password','',PINATTR)}${field('sp2','Repeat password','password','',PINATTR)}
 ${field('st','GitHub token','password')}
 <p><button class="p" id="sGo">Set up</button></p><p id="msg" role="status"></p></div>`);
 $('#sGo').onclick=e=>guarded(e.target,async()=>{
  const cfg={owner:val('so'),repo:val('sr'),users:[]},id=val('su'),pass=$('#sp').value,token=val('st');
  if(!cfg.owner||!cfg.repo||!id||!token)throw new Error('Fill in every field.');
  checkPass(pass);if(pass!==$('#sp2').value)throw new Error('The passwords do not match.');
  let existing=null;try{existing=await freshUsers(cfg,token)}catch(x){if(x.status!==404)throw x}
  if(existing?.users?.length)throw new Error('Setup was already done. Wait a few minutes and reload the page to sign in.');
  await ensureBranch(cfg,token);
  session={owner:cfg.owner,repo:cfg.repo,id,role:'admin',token,key:newKey(),code:newCode()};sha=null;
  let found=true;try{await remoteSha()}catch(x){if(x.status!==404)throw x;found=false}
  if(found){session=null;throw new Error('Data from an earlier setup exists and cannot be opened with a new key. See "Problems" in README.md.')}
  if(!showCode(session.code)){session=null;throw new Error('Setup cancelled.')}
  store.set(CODEKEY,session.code);
  /* users first: if this is interrupted, signing in still works */
  const sealed=await sealFor(pass);cfg.users=[{id,role:'admin',...sealed}];
  await writeUsers(cfg,token,'Set up users');
  await put(JSON.stringify(blank()));
  session.stamp=sealed.data;store.set(SKEY,session);await start();
 });
}
function loginScreen(cfg){
 const needs=cfg.users.some(u=>u.c),saved=store.get(CODEKEY),codeField=field('lc','Company code','text','','autocapitalize="characters"');
 screen(`<form class="card" id="lf" style="max-width:380px;margin:auto"><h2>Sign in</h2>${field('lu','User ID')}${field('lp','Password','password','',cfg.users.every(u=>u.pin)?PINATTR:'')}
 ${!needs?'':saved?`<details><summary>Enter a new company code</summary>${codeField}</details>`:codeField}
 <details><summary>Admin: replace an expired token</summary>${field('lt','New GitHub token','password')}</details>
 <p><button class="p" id="lGo">Sign in</button></p><p id="msg" role="status"></p></form>`);
 $('#lf').onsubmit=e=>{e.preventDefault();guarded($('#lGo'),async()=>{
  const latest=await loadUsers()||cfg,u=latest.users.find(x=>x.id.toLowerCase()===val('lu').toLowerCase()),pass=$('#lp').value,fresh=val('lt');let p;
  const code=u?.c?($('#lc')?.value.trim()||store.get(CODEKEY)||''):'';
  if(u?.c&&!code){if(!$('#lc'))$('#lp').insertAdjacentHTML('afterend',codeField);throw new Error('Enter the company code.')}
  try{p=JSON.parse(await open_(u,secret(pass,code)))}catch(x){throw new Error('Wrong ID, password or company code. A new account can take a few minutes to appear.')}
  if(fresh&&u.role!=='admin')throw new Error('Only the admin can replace the token.');
  session={owner:latest.owner,repo:latest.repo,id:u.id,role:u.role,token:fresh||p.t,key:p.k,oldKey:p.o,code,stamp:u.data};
  try{
   try{await readBlob(await remoteSha())}catch(x){if(!(x.status===404&&u.role==='admin'))throw x;await ensureBranch(session,session.token);sha=null;await put(JSON.stringify(blank()));store.del(CKEY)}
   if(fresh){const c=await freshUsers(session,fresh),sealed=await sealFor(pass,{o:p.o});c.users=c.users.map(x=>x.id===u.id?{id:u.id,role:u.role,...sealed}:x);await writeUsers(c,fresh,'Replace token');session.stamp=sealed.data}
  }catch(x){session=null;throw new Error('Password accepted, but the data could not be opened. '+x.message)}
  if(code)store.set(CODEKEY,code);store.set(SKEY,session);await start();
 })};
}
async function start(){
 $('#who').textContent=session.id;['bSync','bBackup','bOut'].forEach(i=>$('#'+i).hidden=false);
 $('#bUsers').hidden=$('#bRestore').hidden=session.role!=='admin';
 const c=store.get(CKEY);sha=null;base=null;DB=blank();
 if(c){DB=clean(Object.assign(blank(),c.db));sha=c.sha;base=JSON.stringify(DB)}
 showBusy('Loading data…');
 try{const s=await remoteSha();if(s!==sha||!c)accept(await readBlob(s),s)}
 catch(e){if(!c){hideBusy();screen(`<div class="card"><p>Could not load data. ${esc(e.message)}</p><button class="p" onclick="location.reload()">Try again</button> <button onclick="signOut()">Sign out</button></div>`);return}
  toast('Offline: showing the last copy. Changes cannot be saved.')}
 hideBusy();render();
 if(session.role==='admin'&&!session.code)alert('Security upgrade needed: open Users > "Replace token and company code".');
}
function signOut(){store.del(SKEY);store.del(CKEY);location.reload()}
$('#bOut').onclick=()=>{if(confirm('Sign out on this device?'))signOut()};

/* ---------- user management (admin) ---------- */
function usersDlg(){
 modal(`<h2>Users</h2><div id="ulist">Loading…</div>${session.code?'<p class="row"><button id="cShow">Show company code</button><b id="cText"></b></p>':'<p class="tag warn">No company code yet</p>'}<h2 style="margin-top:12px">Add user or reset password</h2>
 ${field('un','User ID')}${field('up','New password (8 digits)','password','',PINATTR)}<label>Role</label><select id="ur"><option value="user">User</option><option value="admin">Admin</option></select>
 <p class="row"><button class="p" id="uSave">Save user</button><button data-x>Close</button></p>
 <details ${session.code?'':'open'}><summary>Replace token and company code</summary><p>Use when someone leaves, a device is lost, or the token is expiring.</p>
 ${field('rt','New GitHub token','password')}${field('rp','Your password','password')}<p><button class="d" id="rGo">Replace now</button></p></details><p id="umsg" role="status"></p>`);
 async function list(c){
  c=c||await freshUsers(session,session.token);
  $('#ulist').innerHTML=`<table>${c.users.map(u=>`<tr><td>${esc(u.id)}</td><td>${esc(u.role)}</td><td>${u.id===session.id?'(you)':`<button class="s d" data-u="${esc(u.id)}">Remove</button>`}</td></tr>`).join('')}</table>`;
  $$('#ulist [data-u]').forEach(b=>b.onclick=()=>guarded(b,async()=>{if(!confirm(`Remove ${b.dataset.u}? To fully block this person, also use "Replace token and company code".`))return;const c=await freshUsers(session,session.token);c.users=c.users.filter(u=>u.id!==b.dataset.u);await writeUsers(c,session.token,'Remove user');await list(c)}));
 }
 list().catch(e=>$('#umsg').textContent=e.message);
 if($('#cShow'))$('#cShow').onclick=()=>$('#cText').textContent=session.code;
 $('#uSave').onclick=e=>guarded(e.target,async()=>{
  const id=val('un'),pass=$('#up').value,role=$('#ur').value;
  if(!session.code)throw new Error('First use "Replace token and company code" below.');
  if(!id)throw new Error('Enter a user ID.');checkPass(pass);
  const self=id.toLowerCase()===session.id.toLowerCase();
  if(self&&role!=='admin')throw new Error('You cannot remove your own admin role.');
  const c=await freshUsers(session,session.token),sealed=await sealFor(pass,self?{o:session.oldKey}:{});
  c.users=c.users.filter(u=>u.id.toLowerCase()!==id.toLowerCase()).concat({id:self?session.id:id,role,...sealed});
  await writeUsers(c,session.token,'Save user');if(self){session.stamp=sealed.data;store.set(SKEY,session)}
  $('#un').value=$('#up').value='';toast('User saved');await list(c);
 });
 $('#rGo').onclick=e=>guarded(e.target,async()=>{
  const token=val('rt'),pass=$('#rp').value;if(!token)throw new Error('Enter the new token.');
  if(busy)throw new Error('Wait for saving to finish.');
  const c=await freshUsers(session,token),mine=c.users.find(u=>u.id===session.id);
  try{await open_(mine,secret(pass,mine.c?session.code:''))}catch(x){throw new Error('Your password is wrong.')}
  if(token===session.token&&!session.code)throw new Error('Use a NEW token for the security upgrade.');
  if(!confirm('All other users will be removed and must be added again. Continue?'))return;
  const old={...session};
  /* load the latest data with the current key before changing anything */
  session.token=token;let s,text;
  try{s=await remoteSha();text=await readBlob(s)}catch(x){session=old;throw x}
  const next={...session,key:newKey(),oldKey:old.key,code:newCode()};
  if(!showCode(next.code)){session=old;throw new Error('Cancelled. Nothing was changed.')}
  session=next;let sealed;
  try{sealed=await sealFor(pass,{o:old.key});c.users=[{id:session.id,role:'admin',...sealed}];await writeUsers(c,token,'Replace token and key')}catch(x){session=old;throw x}
  session.stamp=sealed.data;store.set(CODEKEY,session.code);store.set(SKEY,session);
  accept(text,s);
  try{await put(text);store.set(CKEY,{sha,db:DB})}catch(x){throw new Error('Token and company code saved, but the data was not re-encrypted: '+x.message+' Press the button again.')}
  render();usersDlg();toast('Done. Delete the old token on GitHub, then add users again.');
 });
}
$('#bUsers').onclick=usersDlg;

/* ---------- start ---------- */
(async function boot(){
 if('serviceWorker' in navigator&&location.protocol.startsWith('http'))navigator.serviceWorker.register('service-worker.js').catch(()=>{});
 if(!window.crypto?.subtle){screen('<div class="card">Open this app from its https:// web address.</div>');return}
 const saved=store.get(SKEY);
 if(saved){
  session=saved;
  /* sign out if the account was removed or its password was reset (checked against GitHub, not the cached page) */
  let c=null;try{c=await freshUsers(saved,saved.token)}catch(e){try{c=await freshUsers(saved)}catch(x){}}
  if(c){const u=c.users.find(x=>x.id===saved.id);if(!u||u.data!==saved.stamp)return signOut();session.role=u.role}
  return start();
 }
 screen('<div class="card">Loading…</div>');
 try{const c=await loadUsers();c?.users?.length?loginScreen(c):setupScreen()}
 catch(e){screen(`<div class="card"><p>${esc(e.message)}</p><button class="p" onclick="location.reload()">Try again</button></div>`)}
})();
