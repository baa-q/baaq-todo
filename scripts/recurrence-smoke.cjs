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
 for(const kind of ['daily','weekly','monthly','quarterly']){
   await evalPage(`(()=>{const s=document.querySelector('select[aria-label="반복 주기"]');s.value='${kind}';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
   await until(()=>evalPage('Boolean(document.querySelector(".recurrence-preview strong") && document.querySelector(".recurrence-dialog button[type=submit]:enabled"))'));
 }
 assert.equal(await evalPage('Array.from(document.querySelectorAll("select")).find(n=>n.getAttribute("aria-label")==="분기의 몇 번째 달").closest("label").hidden'),false);
 assert.ok(await click('저장'));await until(async()=>(await state()).recurrences.length===1);
 await stop();
 const db=new DatabaseSync(path.join(folder,'workspace.db'));
 const stamp=new Date();stamp.setDate(stamp.getDate()-1);stamp.setHours(0,0,0,0);
 const rule=JSON.stringify({kind:'daily',time:'00:00'});
 db.prepare('UPDATE task_recurrence SET rule=?,next_at=? WHERE source_id=?').run(rule,stamp.getTime(),source);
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
 live.prepare('UPDATE task_recurrence SET next_at=? WHERE source_id=?').run(Date.now()+3000,source);
 live.close();
 await until(async()=>(await state()).tasks.length===3);
 await pause(1400);
 assert.equal((await state()).tasks.length,3);
 await stop();
 await start();
 assert.equal((await state()).tasks.length,3);
 assert.equal((await state()).missed.count,0);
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
 await until(async()=>(await state()).tasks.length===5);
 await stop();
 seedMissed();
 await start();
 await until(()=>evalPage('Boolean(document.querySelector(".missed-dialog[open]"))'));
 assert.ok(await click('건너뛰기'));
 await until(async()=>(await state()).missed.count===0);
 assert.equal((await state()).tasks.length,5);
 console.log('PASS: WebView2 five font sizes and persistence; four recurrence previews; missed prompts support all, selected, and skip; live scheduled card created once.');
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(stop);
