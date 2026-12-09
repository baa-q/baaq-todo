const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {spawn,spawnSync}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const folder=fs.mkdtempSync(path.join(root,'.test-output','tauri-ui-'));
const exe=process.env.BAAQ_EXECUTABLE||path.join(root,'src-tauri/target/release/baaq-todo.exe');
const port=19337;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(f){for(let i=0;i<120;i++){const value=await f();if(value)return value;await pause(250);}throw Error('Timed out waiting for app');}
async function call(page,action,payload={}){const r=await page.evaluate(({action,payload})=>window.sticky.call(action,payload),{action,payload});assert.equal(r.ok,true,r.error);return r.value;}
function clipboard(){const result=spawnSync(process.env.BAAQ_PWSH||'powershell.exe',['-NoProfile','-Command','[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ConvertTo-Json -Compress -InputObject (Get-Clipboard -Raw)'],{encoding:'utf8',windowsHide:true});if(result.status!==0)throw Error(result.stderr);return JSON.parse(result.stdout.replace(/^\uFEFF/,''));}
(async()=>{
 let child,browser;const errors=[];
 async function launch(){child=spawn(exe,[],{cwd:root,windowsHide:true,env:{...process.env,BAAQ_TEST_WORKSPACE:folder,WEBVIEW2_USER_DATA_FOLDER:path.join(folder,'.webview'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${port}`},stdio:'ignore'});child.on('error',e=>errors.push(e.message));await until(async()=>{try{const r=await fetch(`http://127.0.0.1:${port}/json/version`);return r.ok;}catch{return false;}});browser=await chromium.connectOverCDP(`http://127.0.0.1:${port}`);return await until(async()=>{const pages=browser.contexts().flatMap(c=>c.pages());return pages.filter(p=>p.url().includes('?note=')).length===2?pages.filter(p=>p.url().includes('?note=')):null;});}
 async function stop(){if(browser){await browser.close();browser=null;}if(child){child.kill();await new Promise(resolve=>child.once('exit',resolve));child=null;}await pause(500);}
 try{
  const pages=await launch();for(const p of pages){p.on('pageerror',e=>errors.push(e.message));await p.waitForSelector('.task-section');}
  const state=await call(pages[0],'state');const todayId=state.notes.find(n=>n.kind==='today').id,backlogId=state.notes.find(n=>n.kind==='backlog').id;
  const today=pages.find(p=>p.url().includes(todayId)),backlog=pages.find(p=>p.url().includes(backlogId));
  await today.locator('#new-task-todo').fill('주간보고 자료 작성');await today.locator('#new-task-todo').press('Enter');await today.locator('.task').waitFor();
  await today.locator('.task').click({button:'right'});await today.getByRole('menuitem',{name:'이동: 오늘 할 일 / 작업중',exact:true}).click();await today.locator('[data-section=doing] .task').waitFor();
  await today.locator('.task-title').dblclick();
  await today.setViewportSize({width:300,height:480});
  await today.screenshot({path:path.join(root,'.test-output','editor-narrow.png')});
  const layout=await today.locator('.editor').evaluate(form=>{const input=form.querySelector('input').getBoundingClientRect();const buttons=[...form.querySelectorAll('button')].map(b=>({width:b.getBoundingClientRect().width,top:b.getBoundingClientRect().top,whiteSpace:getComputedStyle(b).whiteSpace}));return {overflow:form.scrollWidth>form.clientWidth,inputBottom:input.bottom,buttons};});
  assert.equal(layout.overflow,false);for(const b of layout.buttons){assert.ok(b.width>=49);assert.ok(b.top>=layout.inputBottom);assert.equal(b.whiteSpace,'nowrap');}
  await today.getByRole('textbox',{name:'업무 수정'}).fill('취소할 제목');await today.getByRole('textbox',{name:'업무 수정'}).press('Escape');assert.equal((await call(today,'state')).tasks[0].title,'주간보고 자료 작성');
  await today.setViewportSize({width:360,height:480});await today.locator('.task-title').dblclick();await today.getByRole('textbox',{name:'업무 수정'}).fill('주간보고 자료 작성 완료');await today.screenshot({path:path.join(root,'.test-output','editor-default.png')});await today.locator('.editor').screenshot({path:path.join(root,'.test-output','editor-detail.png')});await today.getByRole('button',{name:'저장',exact:true}).click();
  let task=(await call(today,'state')).tasks[0];
  await backlog.evaluate(({id,folder})=>{const data=new DataTransfer();data.setData('application/x-sticky-task',JSON.stringify({id,folder}));document.querySelector('.list[data-section=later]').dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:data}));},{id:task.id,folder:(await call(today,'state')).folder});
  await backlog.locator('[data-section=later] .task').waitFor();await backlog.getByRole('button',{name:'완료',exact:true}).click();await today.locator('.task.done').waitFor();
  await today.getByRole('button',{name:'완료 목록 복사',exact:true}).click();await until(async()=>await clipboard()==='주간보고 자료 작성 완료');
  await today.getByRole('button',{name:'완료 이력',exact:true}).click();
  const history=await until(async()=>browser.contexts().flatMap(c=>c.pages()).find(p=>p.url().includes('view=history')));history.on('pageerror',e=>errors.push(e.message));await history.locator('.task.done').waitFor();
  const other=await call(today,'task:add',{noteId:todayId,title:'개인정보영향평가 질의 대응',section:'done'});await until(async()=>(await history.locator('.task.done').count())===2);
  await history.getByRole('button',{name:'목록 복사',exact:true}).click();const expected=(await history.locator('.task-title').allTextContents()).join('\r\n');await until(async()=>clipboard()===expected);
  await history.locator('.date-label button').click();assert.equal(clipboard(),expected);
  await history.getByRole('searchbox').fill('주간보고');await history.getByRole('button',{name:'목록 복사',exact:true}).click();await until(async()=>clipboard()==='주간보고 자료 작성 완료');
  await history.getByRole('button',{name:'완료 취소',exact:true}).click();await backlog.locator('[data-section=later] .task').waitFor();
  await history.getByRole('button',{name:'전체',exact:true}).click();await history.screenshot({path:path.join(root,'.test-output','tauri-history.png')});
  await call(today,'task:reminder',{id:task.id,dueAt:new Date(Date.now()+86400000*2).toISOString(),offsets:[1440,240,60,0]});await backlog.locator('.due-badge').waitFor();
  await today.getByRole('button',{name:'항상 위에 표시',exact:true}).click();await until(async()=>(await call(today,'state')).notes.find(n=>n.id===todayId).pinned===1);
  await today.getByRole('button',{name:'색상 변경',exact:true}).click();await today.getByRole('button',{name:'분홍색',exact:true}).click();await until(async()=>(await call(today,'state')).notes.find(n=>n.id===todayId).color==='rose');
  await today.screenshot({path:path.join(root,'.test-output','tauri-today.png')});await backlog.screenshot({path:path.join(root,'.test-output','tauri-backlog.png')});
  if(process.env.BAAQ_TEST_NOTIFICATION==='1'){
    await call(today,'task:reminder',{id:task.id,dueAt:new Date(Date.now()+3000).toISOString(),offsets:[0]});
    const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(path.join(folder,'workspace.db'));
    try{await until(async()=>db.prepare("SELECT count(*) AS n FROM task_reminders WHERE outcome='notified'").get().n===1);await pause(1500);assert.equal(db.prepare("SELECT count(*) AS n FROM task_reminders WHERE outcome='notified'").get().n,1);}finally{db.close();}
  }
  await call(today,'task:delete',{id:other});await stop();
  const reopened=await launch();await reopened[0].waitForSelector('.task-section');const saved=await call(reopened[0],'state');assert.equal(saved.tasks.length,1);assert.equal(saved.tasks[0].section,'later');assert.ok(saved.tasks[0].due_at);assert.equal(saved.notes.find(n=>n.id===todayId).color,'rose');assert.equal(saved.notes.find(n=>n.id===todayId).pinned,1);assert.ok(fs.existsSync(path.join(folder,'workspace.before-tauri.db')));assert.deepEqual(errors,[]);
  console.log('PASS: Tauri/WebView2 create/edit, context menu, cross-card drop, completion/restore, plain clipboard/filter/date copy, reminder save, pin/color and restart persistence.');console.log('Fixture: '+folder);
 }finally{await stop();}
})().catch(e=>{console.error(e);process.exitCode=1;});
