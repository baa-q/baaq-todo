const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const project = path.resolve(__dirname, '..');
const folder = fs.mkdtempSync(path.join(project, '.test-output', 'copy-'));
(async()=>{
  let app;
  try {
    app=await electron.launch({executablePath:require('electron'),args:[project],env:{...process.env,STICKY_TEST_WORKSPACE:folder,ELECTRON_RUN_AS_NODE:undefined}});
    const first=await app.firstWindow();await first.waitForSelector('.task-section');
    const state=await first.evaluate(async()=> (await window.sticky.call('state')).value);
    const id=state.notes.find(n=>n.kind==='today').id;
    const page=app.windows().find(w=>new URL(w.url()).searchParams.get('note')===id);
    const titles=['주간보고 자료 작성','개인정보영향평가 질의 대응'];
    await page.evaluate(async({id,titles})=>{for(const title of titles){const task=await window.sticky.call('task:add',{noteId:id,title,section:'todo'});await window.sticky.call('task:complete',{id:task.value,done:true});}},{id,titles});
    await page.locator('.task.done').first().waitFor();
    await page.getByRole('button',{name:'완료 목록 복사',exact:true}).click();
    const read=()=>app.evaluate(({clipboard})=>clipboard.readText());
    assert.deepEqual((await read()).split('\r\n').sort(),titles.slice().sort());
    const pending=app.waitForEvent('window');await page.getByRole('button',{name:'완료 이력',exact:true}).click();const history=await pending;
    await history.locator('.task.done').first().waitFor();
    await history.getByRole('button',{name:'목록 복사',exact:true}).click();
    const expected=(await history.locator('.task-title').allTextContents()).join('\r\n');
    assert.equal(await read(),expected);
    await history.locator('.date-label button').click();assert.equal(await read(),expected);
    const selection=await history.evaluate(()=>{const range=document.createRange();range.selectNodeContents(document.querySelector('.history'));const selected=window.getSelection();selected.removeAllRanges();selected.addRange(range);const data=new DataTransfer();document.querySelector('.task-title').dispatchEvent(new ClipboardEvent('copy',{bubbles:true,cancelable:true,clipboardData:data}));selected.removeAllRanges();return {text:data.getData('text/plain'),types:[...data.types]};});
    assert.equal(selection.text,expected);assert.deepEqual(selection.types,['text/plain']);
    await history.getByRole('searchbox').fill('주간보고');
    await history.getByRole('button',{name:'목록 복사',exact:true}).click();assert.equal(await read(),titles[0]);
    await history.getByRole('searchbox').fill('없는 업무');assert.equal(await history.getByRole('button',{name:'목록 복사',exact:true}).isDisabled(),true);
    await history.getByRole('button',{name:'전체',exact:true}).click();
    await history.screenshot({path:path.join(project,'.test-output','copy-history.png')});
    console.log('PASS: section, history, date, filtered and selection plain-text copy; empty list disabled.');
  } finally {if(app)await app.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
