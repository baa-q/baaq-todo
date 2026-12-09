const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const project = path.resolve(__dirname, '..');
fs.mkdirSync(path.join(project,'.test-output'),{recursive:true});
const folder = fs.mkdtempSync(path.join(project, '.test-output', 'workspace-'));
async function launch() {return electron.launch({ executablePath: process.env.STICKY_EXECUTABLE || require('electron'), args: process.env.STICKY_EXECUTABLE ? [] : [project], env: {...process.env, STICKY_TEST_WORKSPACE:folder, ELECTRON_RUN_AS_NODE:undefined} });}
async function read(page){return page.evaluate(async()=> (await window.sticky.call('state')).value);}
(async()=>{
  let app;const errors=[];
  try {
    app=await launch();app.on('window',page=>page.on('pageerror',e=>errors.push(e.message)));
    const first=await app.firstWindow();await first.waitForSelector('.task-section');
    const state=await read(first);assert.equal(state.notes.length,2);
    const todayId=state.notes.find(n=>n.kind==='today').id,backlogId=state.notes.find(n=>n.kind==='backlog').id;
    // Both windows are created synchronously before ready-to-show.
    const today=app.windows().find(w=>new URL(w.url()).searchParams.get('note')===todayId);
    const backlog=app.windows().find(w=>new URL(w.url()).searchParams.get('note')===backlogId);
    await today.waitForSelector('#new-task-todo');await backlog.waitForSelector('#new-task-soon');
    assert.deepEqual(await today.locator('.section-label span:first-child').allTextContents(),['할 일','작업중','완료']);
    assert.deepEqual(await backlog.locator('.section-label span:first-child').allTextContents(),['조만간','한동안']);
    await today.locator('#new-task-todo').fill('기능 검증');await today.locator('#new-task-todo').press('Enter');
    await today.bringToFront();await today.locator('.task').click({button:'right'});
    await today.getByRole('menuitem',{name:'이동: 오늘 할 일 / 작업중',exact:true}).click();
    await today.locator('.task-section[data-section=doing] .task').waitFor();
    await today.locator('.task .label').dblclick();await today.getByRole('textbox',{name:'업무 수정'}).fill('작업 상태와 저장 확인');await today.getByRole('button',{name:'저장',exact:true}).click();
    await today.locator('.task').focus();await today.locator('.task').press('Shift+F10');
    await today.getByRole('menuitem',{name:'완료',exact:true}).click();await today.locator('.task-section[data-section=done] .task').waitFor();
    await today.locator('.task').click({button:'right'});await today.getByRole('menuitem',{name:'완료 취소',exact:true}).click();await today.locator('.task-section[data-section=doing] .task').waitFor();
    const task=(await read(today)).tasks[0];
    await backlog.evaluate(({id,folder})=>{const d=new DataTransfer();d.setData('application/x-sticky-task',JSON.stringify({id,folder}));document.querySelector('.list[data-section=later]').dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:d}));},{id:task.id,folder});
    await backlog.locator('.task-section[data-section=later] .task').waitFor();
    await backlog.getByRole('button',{name:'완료',exact:true}).click();await today.locator('.task.done').waitFor();
    const newWindow=app.waitForEvent('window');await today.getByRole('button',{name:'완료 이력',exact:true}).click();const history=await newWindow;
    await history.locator('.task.done').waitFor();await history.getByRole('button',{name:'완료 취소',exact:true}).click();
    await backlog.locator('.task-section[data-section=later] .task').waitFor();
    await today.getByRole('button',{name:'항상 위에 표시',exact:true}).click();
    await today.waitForFunction(async()=> (await window.sticky.call('state')).value.notes.some(n=>n.kind==='today'&&n.pinned===1));
    await today.screenshot({path:path.join(project,'.test-output','today-v02.png')});await backlog.screenshot({path:path.join(project,'.test-output','backlog-v02.png')});
    await app.close();app=await launch();const reopened=await app.firstWindow();await reopened.waitForSelector('.task-section');
    const persisted=await read(reopened);assert.equal(persisted.tasks.length,1);assert.equal(persisted.tasks[0].section,'later');assert.equal(persisted.tasks[0].note_id,backlogId);assert.equal(persisted.notes.length,2);assert.ok(persisted.notes.some(n=>n.kind==='today'&&n.pinned===1));assert.deepEqual(errors,[]);
    console.log('PASS: two cards, five sections, create/edit, doing/done transitions, completion undo, cross-card drop handler, backlog completion/history restore, pin and restart persistence.');
  } finally {if(app)await app.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
