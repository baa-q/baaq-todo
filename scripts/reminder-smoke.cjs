const {_electron:electron}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
fs.mkdirSync(path.join(root,'.test-output'),{recursive:true});
const folder=fs.mkdtempSync(path.join(root,'.test-output','reminder-'));
async function launch(){return electron.launch({executablePath:process.env.STICKY_EXECUTABLE||require('electron'),args:process.env.STICKY_EXECUTABLE?[]:[root],env:{...process.env,STICKY_TEST_WORKSPACE:folder,ELECTRON_RUN_AS_NODE:undefined}});}
(async()=>{
  let app;
  try{
    app=await launch();const page=await app.firstWindow();await page.waitForSelector('.task-section');
    await app.evaluate(({Tray})=>{
      globalThis.reminderSmoke={requests:[],shown:0};
      const original=Tray.prototype.displayBalloon;
      Tray.prototype.displayBalloon=function(options){globalThis.reminderSmoke.requests.push(options);this.once('balloon-show',()=>globalThis.reminderSmoke.shown++);return original.call(this,options);};
    });
    const input=page.locator('.add-form input').first();await input.fill('데스크탑 알림 검증');await input.press('Enter');
    await page.locator('.task').hover();
    await page.locator('.task-actions').getByRole('button',{name:'알림 설정',exact:true}).waitFor({state:'visible'});
    await page.screenshot({path:path.join(root,'.test-output','task-hover-reminder.png')});
    await page.locator('.task-actions').getByRole('button',{name:'알림 설정',exact:true}).click();
    const dialog=page.locator('dialog');await dialog.waitFor();
    assert.equal(await dialog.locator('input[type=checkbox]:checked').count(),4);
    const date=new Date(Date.now()+2*86400000);const day=`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
    await dialog.getByLabel('알림 날짜',{exact:true}).fill(day);await dialog.getByLabel('알림 시간',{exact:true}).fill('14:30');
    await page.screenshot({path:path.join(root,'.test-output','reminder-dialog.png')});
    await dialog.getByRole('button',{name:'저장',exact:true}).click();await dialog.waitFor({state:'detached'});
    await page.locator('.due-badge').waitFor();
    let task=await page.evaluate(async()=> (await window.sticky.call('state')).value.tasks[0]);
    assert.equal(new Date(task.due_at).getHours(),14);assert.deepEqual(JSON.parse(task.reminder_offsets),[1440,240,60,0]);
    await page.locator('.task').hover();await page.getByRole('button',{name:'알림 설정',exact:true}).click();await page.getByLabel('하루 전',{exact:true}).uncheck();
    await page.locator('dialog').getByRole('button',{name:'저장',exact:true}).click();await page.locator('dialog').waitFor({state:'detached'});
    task=await page.evaluate(async()=> (await window.sticky.call('state')).value.tasks[0]);assert.deepEqual(JSON.parse(task.reminder_offsets),[240,60,0]);
    await page.locator('.task').hover();await page.getByRole('button',{name:'알림 설정',exact:true}).click();await page.getByRole('button',{name:'알림 해제',exact:true}).click();await page.locator('dialog').waitFor({state:'detached'});assert.equal(await page.locator('.due-badge').count(),0);
    const result=await page.evaluate(async id=>window.sticky.call('task:reminder',{id,dueAt:new Date(Date.now()+2500).toISOString(),offsets:[0]}),task.id);assert.equal(result.ok,true);
    await page.waitForTimeout(4500);
    const native=await app.evaluate(()=>globalThis.reminderSmoke);assert.equal(native.requests.length,1);assert.match(native.requests[0].title,/예정 시간 도래/);assert.match(native.requests[0].content,/데스크탑 알림 검증/);
    await app.close();app=await launch();const reopened=await app.firstWindow();await reopened.waitForSelector('.task-section');
    const persisted=await reopened.evaluate(async()=> (await window.sticky.call('state')).value.tasks[0]);assert.ok(persisted.due_at);assert.equal(persisted.id,task.id);
    const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(path.join(folder,'workspace.db'));assert.equal(db.prepare("SELECT count(*) AS n FROM task_reminders WHERE outcome='notified'").get().n,1);db.close();
    console.log(`PASS: hover toolbar to reminder UI, four offsets, edit/remove, native Windows notification request, persisted receipt and settings. Windows balloon-show events: ${native.shown}`);
  }finally{if(app)await app.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
