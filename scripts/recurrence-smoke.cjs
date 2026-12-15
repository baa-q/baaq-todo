const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const root=path.resolve(__dirname,'..');
const out=path.join(root,'.test-output');fs.mkdirSync(out,{recursive:true});
const folder=fs.mkdtempSync(path.join(out,'recurrence-ui-'));
const exe=process.env.BAAQ_EXECUTABLE||path.join(root,'src-tauri/target/release/baaq-todo.exe');
const port=19338;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn){for(let i=0;i<120;i++){const r=await fn();if(r)return r;await pause(200);}throw Error('Timed out waiting for test window');}
let child,socket,sequence=0;
async function evalPage(expression){
 const id=++sequence;
 return new Promise((ok,no)=>{
  const listener=({data})=>{
   const m=JSON.parse(data);if(m.id!==id)return;
   socket.removeEventListener('message',listener);
   if(m.error||m.result.exceptionDetails)return no(Error(m.error?.message||m.result.exceptionDetails.exception?.description||'UI error'));
   ok(m.result.result.value);
  };
  socket.addEventListener('message',listener);
  socket.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}));
 });
}
const state=()=>evalPage('window.sticky?.call("state").then(x=>x.value)');
const click=text=>evalPage(`(()=>{const b=[...document.querySelectorAll('dialog[open] button')].find(b=>b.textContent===${JSON.stringify(text)});if(!b||b.disabled)return false;b.click();return true;})()`);
async function start(){
 child=spawn(exe,[],{cwd:root,windowsHide:true,env:{...process.env,BAAQ_TEST_WORKSPACE:folder,WEBVIEW2_USER_DATA_FOLDER:path.join(folder,'.webview'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${port}`},stdio:'ignore'});
 const pages=await until(async()=>{try{const r=await fetch(`http://127.0.0.1:${port}/json/list`);const tabs=(await r.json()).filter(t=>t.url.includes('?note='));return tabs.length===2&&tabs;}catch{return false;}});
 for(const page of pages){
   socket=new WebSocket(page.webSocketDebuggerUrl);
   await new Promise((ok,no)=>{socket.addEventListener('open',ok,{once:true});socket.addEventListener('error',no,{once:true});});
   await until(()=>evalPage('Boolean(document.querySelector(".task-section"))'));
   if(await evalPage('Boolean(document.querySelector("[data-section=todo]"))'))return;
   socket.close();
 }
 throw Error('Today note missing');
}
async function stop(){
 if(socket){socket.close();socket=null;}
 if(child&&child.exitCode===null){const done=new Promise(ok=>child.once('exit',ok));child.kill();await done;}child=null;
}
async function main(){
 await start();
 const original=await state();
 const note=original.notes.find(n=>n.kind==='today').id;
 const add=await evalPage(`sticky.call('task:add',${JSON.stringify({noteId:note,section:'todo',title:'반복 테스트'})})`);
 assert.ok(add.ok,add.error);
 const source=add.value;
 await until(()=>evalPage('Boolean(document.querySelector(".recurrence-action"))'));
 assert.ok(await evalPage('innerWidth<=460'));
 const taskActions=await evalPage("(()=>{const row=document.querySelector('.task');row.focus();row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));const bar=row.querySelector('.task-actions');return {labels:[...bar.querySelectorAll('button')].map(x=>x.textContent),visible:getComputedStyle(bar).visibility==='visible',singleLine:getComputedStyle(bar).flexWrap==='nowrap',menu:!!document.querySelector('.context-menu')};})()");
 assert.deepEqual(taskActions,{labels:['주기 설정','알림 설정','삭제'],visible:true,singleLine:true,menu:false});
 const sizes=[], paddings=[], leading=[];
 for(const value of ['x-small','small','normal','large','x-large']){
  await evalPage(`(()=>{const s=document.querySelector('.font-size-select');s.value='${value}';s.dispatchEvent(new Event('change'));})()`);
  await until(()=>evalPage(`document.body.dataset.fontSize==='${value}'`));
  sizes.push(await evalPage("parseFloat(getComputedStyle(document.querySelector('.task-title')).fontSize)"));
  paddings.push(await evalPage("parseFloat(getComputedStyle(document.querySelector('.task')).paddingTop)"));
  leading.push(await evalPage("parseFloat(getComputedStyle(document.querySelector('.task .label')).lineHeight)"));
 }
 assert.deepEqual(sizes,[11,12,14,17,20]);
 assert.ok(paddings.every((n,i)=>!i||n>paddings[i-1]),paddings.join(","));
 assert.ok(leading.every((n,i)=>!i||n>leading[i-1]),leading.join(","));
 console.log("Task padding steps: "+paddings.join(", ")+" px");
 await evalPage('document.querySelector(".recurrence-action").click()');
 await until(()=>evalPage('Boolean(document.querySelector(".recurrence-preview strong") && document.querySelector(".recurrence-dialog button[type=submit]:enabled"))'));
 for(const kind of ['daily','weekly','monthly','yearly','quarterly']){
   await evalPage(`(()=>{const s=document.querySelector('select[aria-label="반복 주기"]');s.value='${kind}';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
   await until(()=>evalPage('Boolean(document.querySelector(".recurrence-preview strong") && document.querySelector(".recurrence-dialog button[type=submit]:enabled"))'));
 }
 assert.equal(await evalPage('Array.from(document.querySelectorAll("select")).find(n=>n.getAttribute("aria-label")==="분기의 몇 번째 달").closest("label").hidden'),false);
 assert.ok(await click('저장'));await until(async()=>(await state()).recurrences.length===1);
 assert.equal(await evalPage('Boolean(document.querySelector(".recurrence-badge"))'),false);
 await stop();
 const db=new DatabaseSync(path.join(folder,'workspace.db'));
 const stamp=new Date();stamp.setDate(stamp.getDate()-1);stamp.setHours(0,0,0,0);
 const rule=JSON.stringify({kind:'daily',time:'00:00'});
 db.exec('DROP TABLE recurrence_missed; DROP TABLE task_recurrence; CREATE TABLE task_recurrence(source_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,rule TEXT NOT NULL,next_at INTEGER NOT NULL);');
 db.prepare('INSERT INTO task_recurrence VALUES (?,?,?)').run(source,rule,stamp.getTime());
 db.close();
 await start();
 await until(()=>evalPage('Boolean(document.querySelector(".missed-dialog[open]"))'));
 assert.equal((await state()).tasks.length,1);
 assert.equal((await state()).fontSize,'x-large');
 assert.ok(await evalPage('Array.from(document.querySelectorAll("dialog[open] button")).some(b=>b.textContent==="다 만들기(2건)")'));
 assert.equal(await evalPage('Boolean(document.querySelector(".missed-items"))'),false);
 assert.ok(await click('선택하기'));
 await until(()=>evalPage('document.querySelectorAll(".missed-items input").length===2'));
 await evalPage('document.querySelectorAll(".missed-items input")[1].click()');
 assert.ok(await click('선택한 업무 만들기(1건)'));
 await until(async()=>{const s=await state();return s.tasks.length===2&&s.missed.count===0;});
 const live=new DatabaseSync(path.join(folder,'workspace.db'));
 // Keep the missed-card fixture distinct from the synthetic same-day automatic event.
 live.prepare("UPDATE tasks SET title=? WHERE id<>?").run('Earlier missed card smoke',source);
 live.prepare('UPDATE task_recurrence SET next_at=? WHERE source_id=?').run(Date.now()+3000,source);
 live.close();
 await until(async()=>(await state()).tasks.length===3);
 await pause(1400);
 assert.equal((await state()).tasks.length,3);
 await stop();
 await start();
 assert.equal((await state()).tasks.length,3);
 assert.equal((await state()).missed.count,0);
 const s=await state();
 const backlog=s.notes.find(n=>n.kind==='backlog').id;
 assert.equal(s.tasks.filter(t=>t.note_id===backlog&&t.section==='soon').length,1);
 assert.equal(s.tasks.filter(t=>t.note_id===note&&t.section==='todo').length,2);
 const todaySocket=socket;
 const home=await until(async()=>{const r=await fetch(`http://127.0.0.1:${port}/json/list`);return (await r.json()).find(t=>t.url.includes('?note='+backlog));});
 socket=new WebSocket(home.webSocketDebuggerUrl);
 await new Promise((ok,no)=>{socket.addEventListener('open',ok,{once:true});socket.addEventListener('error',no,{once:true});});
 await until(()=>evalPage('Boolean(document.querySelector("footer button[aria-label=\uC8FC\uAE30\uC801\uC778]"))'));
 assert.equal(await evalPage('document.querySelectorAll("section.task-section").length'),2);
 await evalPage('document.querySelector("footer button[aria-label=\uC8FC\uAE30\uC801\uC778]").click()');socket.close();
 const settings=await until(async()=>{const r=await fetch(`http://127.0.0.1:${port}/json/list`);return (await r.json()).find(t=>t.url.includes('?view=recurring'));});
 socket=new WebSocket(settings.webSocketDebuggerUrl);
 await new Promise((ok,no)=>{socket.addEventListener('open',ok,{once:true});socket.addEventListener('error',no,{once:true});});
 await until(()=>evalPage('document.querySelectorAll(".schedule-row").length===1'));
 assert.equal(await evalPage('Boolean(document.querySelector(".schedule-row .check"))'),false);
 assert.ok(await evalPage('document.body.getBoundingClientRect().bottom >= innerHeight - 1'));
 const oldNext=s.recurrences[0].next_at;
 assert.ok(await evalPage('(()=>{const b=document.querySelector(".schedule-row button[aria-label=\uC0DD\uC131\uD558\uAE30]");if(!b)return false;b.click();return true;})()'));
 await until(async()=>{const v=await state();return v.tasks.length===4&&v.recurrences[0].next_at===oldNext;});
 const firstManual=(await state()).tasks.find(t=>!s.tasks.some(before=>before.id===t.id));
 assert.ok(firstManual);
 assert.equal((await evalPage(`sticky.call('task:delete',{id:${JSON.stringify(firstManual.id)}})`)).ok,true);
 await until(async()=>(await state()).tasks.length===3);
 assert.ok(await evalPage('(()=>{const b=document.querySelector(".schedule-row .task-actions button");b.click();return true;})()'));
 await until(async()=>(await state()).tasks.length===4);
 const recreated=(await state()).tasks.find(t=>!s.tasks.some(before=>before.id===t.id));
 assert.notEqual(recreated.id,firstManual.id);
 assert.equal(recreated.title,firstManual.title);
 assert.ok(await evalPage('(()=>{const f=document.querySelector(".recurring-footer"),l=document.querySelector(".recurring-main .content"),r=l.firstElementChild;const a=r.querySelector(".task-actions");r.focus();if(getComputedStyle(a).visibility!=="visible")return false;document.activeElement.blur();const y=f.getBoundingClientRect().top;const more=Array.from({length:30},()=>r.cloneNode(true));l.append(...more);l.scrollTop=190;const ok=l.scrollTop>0&&Math.abs(f.getBoundingClientRect().top-y)<1&&Math.abs(f.getBoundingClientRect().bottom-innerHeight)<1;more.forEach(x=>x.remove());return ok;})()'));
 await evalPage('document.querySelector(".recurring-footer button").click()');
 await until(()=>evalPage('Boolean(document.querySelector(".schedule-name input:focus"))'));
 assert.ok(await evalPage('document.querySelector(".recurrence-dialog button[type=submit]").disabled'));
 assert.ok(await evalPage('document.querySelector(".recurrence-grid").getBoundingClientRect().top - document.querySelector(".schedule-name input").getBoundingClientRect().bottom >= 15'));
 await evalPage('(()=>{const e=document.querySelector(".schedule-name input");e.value="Direct recurrence smoke";e.dispatchEvent(new Event("input",{bubbles:true}));})()');
 await until(()=>evalPage('Boolean(document.querySelector(".recurrence-preview strong"))'));
 assert.ok(await click('\uC800\uC7A5'));
 await until(()=>evalPage('document.querySelectorAll(".schedule-row").length===2'));
 const afterAdd=await state();
 assert.equal(afterAdd.tasks.length,4);
 assert.ok(afterAdd.recurrences.some(r=>r.title==="Direct recurrence smoke"));
 assert.ok((await evalPage("Array.from(document.querySelectorAll('.schedule-rule'),x=>x.textContent)")).includes('매주 월요일 09:00'));
 assert.ok((await evalPage("Array.from(document.querySelectorAll('.schedule-rule'),x=>x.textContent)")).includes('매일 00:00'));
 await until(()=>evalPage("getComputedStyle(document.querySelector('#toast')).display==='block'"));
 await evalPage("document.querySelector('#toast').click()");
 assert.equal(await evalPage("getComputedStyle(document.querySelector('#toast')).display"),"none");
 assert.deepEqual(await evalPage("Array.from(document.querySelector('.schedule-row .task-actions').querySelectorAll('button'),x=>x.textContent)"),['생성하기','설정','삭제']);
 assert.ok(await evalPage("(()=>{const [target,source]=document.querySelectorAll('.schedule-row');const dataTransfer=new DataTransfer();const clientY=target.getBoundingClientRect().top+2;source.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer}));target.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer,clientY}));const marked=target.classList.contains('schedule-drop-before');target.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer,clientY}));source.dispatchEvent(new DragEvent('dragend',{bubbles:true,dataTransfer}));return marked;})()"));
 await until(async()=>(await evalPage("document.querySelector('.schedule-row').dataset.scheduleId"))===afterAdd.recurrences[1].source_id);
 const afterMove=await state();
 assert.deepEqual(afterMove.recurrences,[...afterAdd.recurrences].reverse());
 assert.equal(afterMove.tasks.length,4);
 const originalRule=afterMove.recurrences[0];
 await evalPage("document.querySelectorAll('.schedule-row .task-actions button')[1].click()");
 await until(()=>evalPage('Boolean(document.querySelector(".schedule-name input:focus"))'));
 await evalPage('(()=>{const e=document.querySelector(".schedule-name input");e.value="Renamed recurrence smoke";e.dispatchEvent(new Event("input",{bubbles:true}));})()');
 await until(()=>evalPage('!document.querySelector(".recurrence-dialog button[type=submit]").disabled'));
 await evalPage('document.querySelector(".recurrence-dialog button[type=submit]").click()');
 await until(()=>evalPage("document.querySelector('.schedule-row .task-title').textContent==='Renamed recurrence smoke'"));
 const afterRename=await state();
 assert.deepEqual(afterRename.recurrences[0],{...originalRule,title:"Renamed recurrence smoke"});
 assert.deepEqual(afterRename.tasks,afterMove.tasks);
 assert.ok(await evalPage("(async()=>{const real=sticky.call;let asked=false;sticky.call=(action,p)=>{if(action==='dialog:confirm'){asked=p.message.includes('반복 설정');return Promise.resolve({ok:true,value:false});}return real(action,p);};try{document.querySelector('.schedule-row .task-actions button:last-child').click();await new Promise(r=>setTimeout(r,30));return asked;}finally{sticky.call=real;}})()"));
 assert.deepEqual((await state()).recurrences,afterRename.recurrences);
 await evalPage("(async()=>{const real=sticky.call;sticky.call=(action,p)=>action==='dialog:confirm'?Promise.resolve({ok:true,value:true}):real(action,p);try{const row=Array.from(document.querySelectorAll('.schedule-row')).find(x=>x.dataset.scheduleId!=="+JSON.stringify(source)+");row.querySelector('.task-actions button:last-child').click();await new Promise(r=>setTimeout(r,30));}finally{sticky.call=real;}})()");
 await until(async()=>(await state()).recurrences.length===1);
 assert.deepEqual((await state()).tasks,afterRename.tasks);
 socket.close();socket=todaySocket;
 const manual=(await state()).tasks.filter(t=>t.note_id===backlog&&t.section==='soon').at(-1);
 assert.ok(manual);
 const completed=await evalPage(`sticky.call('task:complete',${JSON.stringify({id:manual.id,done:true})})`);
 assert.equal(completed.ok,true);
 await stop();
 function seedMissed(){
   const d=new DatabaseSync(path.join(folder,'workspace.db'));
   d.prepare("INSERT INTO recurrence_missed(source_id,fire_at,title) VALUES(?,?,?),(?,?,?)")
      .run(source,stamp.getTime(),'테스트 지난 업무 A',source,stamp.getTime()+1000,'테스트 지난 업무 B');
   d.close();
 }
 seedMissed();
 await start();
 await until(()=>evalPage('Boolean(document.querySelector(".missed-dialog[open]"))'));
 assert.ok(await click('다 만들기(2건)'));
 await until(async()=>(await state()).tasks.length===6);
 await stop();
 seedMissed();
 await start();
 await until(()=>evalPage('Boolean(document.querySelector(".missed-dialog[open]"))'));
 assert.ok(await click('건너뛰기'));
 await until(async()=>(await state()).missed.count===0);
 assert.equal((await state()).tasks.length,6);
 const ageWork=await state(),ageNote=ageWork.notes.find(n=>n.kind==='today').id,ageBacklog=ageWork.notes.find(n=>n.kind==='backlog').id;
 const aged=[];
 for(const [index,days] of [6,8,15].entries()){
   const title='Age badge smoke '+index;
   const result=await evalPage(`sticky.call('task:add',${JSON.stringify({noteId:ageNote,section:index===2?'doing':'todo',title})})`);
   assert.ok(result.ok);
   aged.push({id:result.value,days});
 }
 const d=new DatabaseSync(path.join(folder,'workspace.db'));
 for(const {id,days} of aged)d.prepare('UPDATE tasks SET created_at=? WHERE id=?').run(new Date(Date.now()-days*864e5).toISOString(),id);
 d.close();
 const labels=(ids)=>evalPage(`${JSON.stringify(ids)}.map(id=>{const node=document.querySelector('[data-id="'+id+'"] .task-age');return node?[node.textContent,node.className,node.title]:null;})`);
 await evalPage(`sticky.call('task:edit',${JSON.stringify({id:aged[0].id,title:'Age badge updated'})})`);
 const badges=await until(async()=>{const b=await labels(aged.map(t=>t.id));return b[1]&&b[2]&&b;});
 assert.equal(badges[0],null);
 assert.deepEqual(badges[1].slice(0,2),['1주째','task-age task-age-yellow']);
 assert.deepEqual(badges[2].slice(0,2),['2주째','task-age task-age-red']);
 assert.ok(badges[2][2].startsWith('등록일:'));
 await evalPage(`sticky.call('task:complete',${JSON.stringify({id:aged[1].id,done:true})})`);
 await until(()=>evalPage(`Boolean(document.querySelector('.done[data-id="${aged[1].id}"]'))`));
 assert.equal((await labels([aged[1].id]))[0],null);
 for(const [i,section] of ['soon','later'].entries()){
   const result=await evalPage(`sticky.call('task:move',${JSON.stringify({id:[aged[0],aged[2]][i].id,noteId:ageBacklog,section})})`);
   assert.ok(result.ok);
 }
 socket.close();
 const backAge=await until(async()=>{const r=await fetch('http://127.0.0.1:'+port+'/json/list');return (await r.json()).find(t=>t.url.includes('?note='+ageBacklog));});
 socket=new WebSocket(backAge.webSocketDebuggerUrl);
 await new Promise((ok,no)=>{socket.addEventListener('open',ok,{once:true});socket.addEventListener('error',no,{once:true});});
 const backBadges=await until(async()=>{const b=await labels([aged[0].id,aged[2].id]);return b[1]&&b;});
 assert.equal(backBadges[0],null);
 assert.deepEqual(backBadges[1].slice(0,2),['2주째','task-age task-age-red']);
 console.log('PASS: WebView2 five font sizes and persistence; five recurrence previews; missed prompts support all, selected, and skip; live scheduled card created once; separate settings sticker and early creation in soon; generated tasks can complete; full-height window, direct setup and compact action menu.');
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(stop);
