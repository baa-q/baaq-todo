const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {Workspace}=require('../src/main/database.cjs');
const {dispatchNextReminder}=require('../src/main/reminders.cjs');
const minute=60000, hour=60*minute, day=24*hour, base=Date.UTC(2030,0,1);
function fixture(t){const w=new Workspace(fs.mkdtempSync(path.join(require('node:os').tmpdir(),'sticky-reminders-')));t.after(()=>w.close());return w;}
function create(w){return w.addTask(w.state().notes[0].id,'알림 테스트');}
test('all four boundaries fire exactly once and survive reopen',t=>{
  const w=fixture(t),id=create(w),due=base+2*day,received=[];
  w.setReminder(id,new Date(due).toISOString(),[1440,240,60,0],base);
  for(const offset of [1440,240,60,0]){
    const fire=due-offset*minute;
    assert.equal(dispatchNextReminder(w,m=>received.push(m),fire-1),false);
    assert.equal(dispatchNextReminder(w,m=>received.push(m),fire),true);
    assert.equal(dispatchNextReminder(w,m=>received.push(m),fire),false);
  }
  assert.equal(received.length,4);assert.match(received[0].title,/하루 전/);assert.match(received[3].title,/예정 시간 도래/);
  const reopened=new Workspace(w.folder);assert.equal(dispatchNextReminder(reopened,()=>assert.fail('duplicate'),due+day),false);reopened.close();
});
test('late startup collapses missed thresholds to one notification per task',t=>{
  const w=fixture(t),id=create(w),due=base+2*day,sent=[];
  w.setReminder(id,new Date(due).toISOString(),[1440,240,60,0],base);
  dispatchNextReminder(w,m=>sent.push(m),due+hour);
  assert.equal(sent.length,1);assert.match(sent[0].title,/놓친 알림/);assert.match(sent[0].content,/예정 시간 도래/);
  assert.equal(w.dueReminders(due+hour).length,0);
  assert.equal(w.db.prepare("SELECT count(*) AS n FROM task_reminders WHERE outcome='superseded'").get().n,3);
});
test('past lead times are skipped; date edits reset schedules and identical saves preserve receipts',t=>{
  const w=fixture(t),id=create(w),due=base+2*hour;
  w.setReminder(id,new Date(due).toISOString(),[1440,240,60,0],base);
  assert.equal(w.dueReminders(base).length,0);
  dispatchNextReminder(w,()=>{},due-hour);
  w.setReminder(id,new Date(due).toISOString(),[0,60,240,1440],due-hour+1);
  assert.equal(w.dueReminders(due-hour+1).length,0);
  w.setReminder(id,new Date(due+day).toISOString(),[60,0],base);
  assert.equal(w.dueReminders(due).length,0);
  assert.throws(()=>w.setReminder(id,'invalid',[0],base));assert.throws(()=>w.setReminder(id,new Date(base-1).toISOString(),[0],base));
  assert.throws(()=>w.setReminder(id,new Date(due).toISOString(),[5],base));assert.throws(()=>w.setReminder(id,new Date(due).toISOString(),[],base));
  assert.equal(w.task(id).due_at,new Date(due+day).toISOString());
  w.setReminder(id,null,[]);assert.equal(w.task(id).due_at,null);assert.equal(w.db.prepare('SELECT count(*) AS n FROM task_reminders').get().n,0);
});
test('completed/deleted tasks do not notify; undo skips elapsed alerts but retains future alerts',t=>{
  const w=fixture(t),id=create(w),due=Date.now()+2*day;
  w.setReminder(id,new Date(due).toISOString(),[1440,0]);
  w.completeTask(id,true);assert.equal(w.dueReminders(due+day).length,0);
  w.db.prepare('UPDATE task_reminders SET fire_at=? WHERE task_id=? AND offset_minutes=1440').run(Date.now()-1000,id);
  w.completeTask(id,false);assert.equal(w.dueReminders(Date.now()).length,0);
  assert.equal(w.dueReminders(due).length,1);
  w.deleteTask(id);assert.equal(w.db.prepare('SELECT count(*) AS n FROM task_reminders').get().n,0);
});
test('send failures can retry; multiple due tasks are delivered on separate ticks',t=>{
  const w=fixture(t),a=create(w),b=create(w),due=base+day;
  for(const id of [a,b])w.setReminder(id,new Date(due).toISOString(),[0],base);
  assert.throws(()=>dispatchNextReminder(w,()=>{throw Error('OS error');},due));assert.equal(w.dueReminders(due).length,2);
  const sent=[];dispatchNextReminder(w,m=>sent.push(m.taskId),due);dispatchNextReminder(w,m=>sent.push(m.taskId),due);
  assert.equal(new Set(sent).size,2);assert.equal(w.dueReminders(due).length,0);
});
