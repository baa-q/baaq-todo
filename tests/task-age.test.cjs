const test=require('node:test');
const assert=require('node:assert/strict');
const now=Date.parse('2026-12-15T00:00:00Z');
const week=7*24*60*60*1000;
const row=elapsed=>({created_at:new Date(now-elapsed).toISOString()});
test('age badges use full elapsed weeks and switch from yellow to red',async()=>{
  const {taskAge}=await import('../src/renderer/task-age.mjs');
  assert.equal(taskAge(row(week-1),now),null);
  assert.deepEqual(taskAge(row(week),now),{weeks:1,tone:'yellow'});
  assert.deepEqual(taskAge(row(2*week-1),now),{weeks:1,tone:'yellow'});
  assert.deepEqual(taskAge(row(2*week),now),{weeks:2,tone:'red'});
  assert.deepEqual(taskAge(row(8*week),now),{weeks:8,tone:'red'});
});
test('move, edit and due date do not change badge eligibility; completion hides it',async()=>{
  const {taskAge}=await import('../src/renderer/task-age.mjs');
  const task=row(2*week);
  for(const section of ['todo','doing','soon','later']){
    assert.deepEqual(taskAge({...task,section,title:'Edited',updated_at:new Date(now).toISOString(),due_at:'2027-01-01'},now),{weeks:2,tone:'red'});
  }
  assert.equal(taskAge({...task,completed_at:new Date(now).toISOString()},now),null);
  assert.equal(taskAge(row(-1),now),null);
  assert.equal(taskAge({},now),null);
});
