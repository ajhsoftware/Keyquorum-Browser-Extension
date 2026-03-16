function qs(sel){return document.querySelector(sel);} let __kqTyping=false; function isTyping(){return __kqTyping;}
function setPill(mode,text){const el=qs('#status');el.className='pill '+(mode||'offline');el.textContent=text||'Offline';}
function setHealth(id,ok,text,warn=false){const dot=qs('#dot'+id);const txt=qs('#txt'+id);if(dot)dot.className='dot '+(ok?'ok':(warn?'warn':'')); if(txt)txt.textContent=text||'';}
async function loadCfg(){return new Promise(res=>chrome.storage.local.get({token:'',autoFillOnLoad:true,autoFillOnFocus:false,port:8742},res));}
function renderChoices(list){const box=qs('#choices'); box.innerHTML=''; if(!list||!list.length){box.classList.add('hidden'); return;} list.forEach((e,idx)=>{const div=document.createElement('div'); div.className='choice'; const left=document.createElement('div'); const primary=e.label||e.title||e.name||`Entry ${idx+1}`; const meta=e.username||e.email||e.name||''; left.innerHTML=`<div><b>${primary}</b></div><div class="meta">${meta}</div>`; const btn=document.createElement('button'); btn.textContent='Fill'; btn.addEventListener('click',()=>chrome.runtime.sendMessage({type:'kq_fill_choice',entry:e},()=>{})); div.append(left,btn); box.append(div);}); box.classList.remove('hidden');}
function renderPending(item){const card=qs('#pendingSaveCard'); if(!item){card.classList.add('hidden'); return;} qs('#pendingText').textContent='We detected a login submission on this page.'; qs('#pendingSite').textContent=item.origin||item.url||'This site'; qs('#pendingUser').textContent=item.username||item.email||''; card.classList.remove('hidden');}
async function refresh(){
  const cfg=await loadCfg();
  if(!isTyping()) qs('#token').value=cfg.token||'';
  qs('#port').value=cfg.port||8742;
  qs('#footPort').textContent=cfg.port||8742;
  qs('#autoLoad').checked=!!cfg.autoFillOnLoad;
  qs('#autoFocus').checked=!!cfg.autoFillOnFocus;
  const gated=document.querySelectorAll('.gated');
  gated.forEach(g=>g.style.display=(cfg.token?'':'none'));

  // Always clear visible choices before rebuilding status so stale entries never linger.
  renderChoices([]);

  chrome.runtime.sendMessage({type:'kq_health'}, r=>{
    if(!r||!r.ok){
      setPill('offline','Offline');
      setHealth('Bridge',false,'Bridge not reachable');
      setHealth('Token',false,cfg.token?'Token not validated':'Token missing');
      setHealth('Signed',false,'Signed request not confirmed');
      setHealth('Vault',false,'Vault unavailable to browser');
      return;
    }
    const d=r.data||{};
    const bridge=!!d.bridge;
    const token=!!d.token_valid;
    const signed=!!d.signed_auth;
    const vault=!!d.vault_unlocked;
    const ready=!!d.autofill_ready;
    const compat=!!d.compat;
    const queryWorked=!!d.query_worked;
    const appVault=!!d.app_vault_unlocked;
    const authMode=d.auth_mode||'none';

    setHealth('Bridge',bridge, bridge?'Bridge reachable':'Bridge offline');
    setHealth('Token',token, token?(queryWorked?'Token accepted (live query ok)':'Token accepted'):(cfg.token?'Token rejected':'Token missing'));
    setHealth('Signed',signed, signed?'Signed auth confirmed':'Signed request not confirmed');

    let vaultText='Vault unavailable to browser';
    let vaultWarn=false;
    if(vault){
      vaultText=ready?'Vault unlocked and ready':'Vault available';
    } else if(appVault && !token){
      vaultText='App vault unlocked, browser not authorised';
      vaultWarn=true;
    } else if(appVault && token){
      vaultText='App vault unlocked, auth not complete';
      vaultWarn=true;
    }
    setHealth('Vault',vault,vaultText,vaultWarn);

    if(bridge&&(signed||queryWorked)&&token&&(ready||vault)){
      setPill('ok','Connected');
    } else if(bridge){
      setPill('locked','Bridge reachable');
    } else {
      setPill('offline','Offline');
    }

    // Rebuild live choices only when the current browser auth really works.
    if(token && (signed || queryWorked)){
      chrome.runtime.sendMessage({type:'kq_list_matches'}, rr=>{
        const entries=(rr&&rr.entries)||[];
        const mode=(rr&&rr.auth_mode)||authMode;
        if((mode==='signed' || entries.length) && entries.length){
          renderChoices(entries);
        } else {
          renderChoices([]);
        }
      });
    } else {
      renderChoices([]);
    }
  });
  chrome.runtime.sendMessage({type:'kq_get_pending_login'}, r=>renderPending(r&&r.item?r.item:null));
}
document.addEventListener('DOMContentLoaded', async()=>{ qs('#token').addEventListener('focus',()=>{__kqTyping=true}); qs('#token').addEventListener('blur',()=>{__kqTyping=false}); qs('#token').addEventListener('input',()=>{__kqTyping=true}); qs('#token').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();qs('#saveToken').click();}}); await refresh(); qs('#refreshHealth').addEventListener('click',()=>refresh()); qs('#saveToken').addEventListener('click',()=>{const token=qs('#token').value.trim(); chrome.runtime.sendMessage({type:'kq_set_token',token},()=>refresh());}); qs('#clearToken').addEventListener('click',()=>chrome.runtime.sendMessage({type:'kq_clear_token'},()=>refresh())); qs('#savePort').addEventListener('click',()=>{const port=parseInt(qs('#port').value||'8742',10); chrome.runtime.sendMessage({type:'kq_set_port',port},()=>refresh());}); qs('#autoLoad').addEventListener('change',()=>chrome.runtime.sendMessage({type:'kq_set_prefs',autoFillOnLoad:qs('#autoLoad').checked,autoFillOnFocus:qs('#autoFocus').checked})); qs('#autoFocus').addEventListener('change',()=>chrome.runtime.sendMessage({type:'kq_set_prefs',autoFillOnLoad:qs('#autoLoad').checked,autoFillOnFocus:qs('#autoFocus').checked})); qs('#openDemo').addEventListener('click',()=>chrome.tabs.create({url:'https://ajhsoftware.github.io/kq-test-pages/'})); qs('#fillNow').addEventListener('click',()=>chrome.runtime.sendMessage({type:'kq_autofill_first'},()=>{})); qs('#chooseFill').addEventListener('click',()=>chrome.runtime.sendMessage({type:'kq_list_matches'},r=>renderChoices(r&&r.entries||[]))); qs('#openPwgen').addEventListener('click',()=>chrome.runtime.sendMessage({type:'kq_show_pwgen'})); qs('#genHere').addEventListener('click',()=>{const options={length:parseInt(qs('#len').value||'20',10),use_symbols:qs('#symbols').checked,avoid_ambiguous:qs('#ambig').checked}; chrome.runtime.sendMessage({type:'kq_gen_pw',options},(r)=>{let pw=r&&((r.json&&r.json.password)||r.password)||''; const finish=(pw2)=>{qs('#pwOut').value=pw2||''; if(pw2) navigator.clipboard.writeText(pw2).catch(()=>{});}; if(pw){finish(pw); return;} chrome.runtime.sendMessage({type:'kq_gen_pw_local',options},(rr)=>{finish(rr&&rr.password||'');});});});
qs('#openAppSite').addEventListener('click',()=>chrome.tabs.create({url:'https://ajhsoftware.uk/'})); qs('#openTestPage').addEventListener('click',()=>chrome.tabs.create({url:'https://ajhsoftware.github.io/kq-test-pages/'})); qs('#openGithub').addEventListener('click',()=>chrome.tabs.create({url:'https://github.com/ajhsoftware'})); qs('#openBmac').addEventListener('click',()=>chrome.tabs.create({url:'https://buymeacoffee.com/ajhsoftware'})); qs('#openKofi').addEventListener('click',()=>chrome.tabs.create({url:'https://ko-fi.com/ajhsoftware'})); qs('#openPaypal').addEventListener('click',()=>chrome.tabs.create({url:'https://paypal.me/AJHSoftwareUK'})); qs('#savePending').addEventListener('click',()=>chrome.runtime.sendMessage({type:'kq_save_pending_login'},()=>refresh())); qs('#ignorePending').addEventListener('click',()=>chrome.runtime.sendMessage({type:'kq_ignore_pending_login'},()=>refresh())); });