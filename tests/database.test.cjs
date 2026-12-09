const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { Workspace } = require('../src/main/database.cjs');
function fixture(t){const folder=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'sticky-test-'));const w=new Workspace(folder);t.after(()=>w.close());return w;}
test('two cards, valid sections, ordering and rollback on invalid drop',t=>{
  const w=fixture(t),[a,b]=w.state().notes;
  assert.deepEqual(w.state().notes.map(n=>n.title),['오늘 할 일','할 일']);
  const x=w.addTask(a.id,'첫 업무'),y=w.addTask(b.id,'둘째 업무','later');
  w.moveTask(x,b.id,y,'later');assert.deepEqual(w.state().tasks.filter(t=>t.note_id===b.id).map(t=>t.id),[x,y]);
  w.moveTask(y,b.id,x,'later');assert.deepEqual(w.state().tasks.filter(t=>t.note_id===b.id).map(t=>t.id),[y,x]);
  assert.throws(()=>w.moveTask(x,b.id,'invalid','later'));assert.equal(w.task(x).section,'later');
  assert.throws(()=>w.addTask(b.id,'잘못된 항목','doing'));assert.throws(()=>w.addTask(a.id,'  '));
  assert.throws(()=>w.deleteNote(a.id));assert.throws(()=>w.addNote());
});
test('completion from backlog moves to today and restores original section',t=>{
  const w=fixture(t),[a,b]=w.state().notes,id=w.addTask(b.id,'기록할 일','later');
  w.completeTask(id,true);assert.equal(w.task(id).note_id,a.id);assert.equal(w.task(id).section,'done');assert.ok(w.task(id).completed_at);
  w.completeTask(id,false);assert.equal(w.task(id).note_id,b.id);assert.equal(w.task(id).section,'later');assert.equal(w.task(id).completed_at,null);
  w.moveTask(id,a.id,null,'doing');w.completeTask(id,true);w.completeTask(id,false);assert.equal(w.task(id).section,'doing');
  w.moveTask(id,a.id,null,'done');w.moveTask(id,b.id,null,'soon');assert.equal(w.task(id).completed_at,null);
  w.updateNote(a.id,{color:'rose',pinned:true});w.bounds(a.id,{x:-120,y:45,width:400,height:500});
  const second=new Workspace(w.folder);assert.equal(second.task(id).section,'soon');assert.equal(second.note(a.id).x,-120);assert.equal(second.note(a.id).pinned,1);second.close();
});
test('legacy workspace migrates without losing tasks, history or bounds and is idempotent',t=>{
  const folder=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'sticky-migration-'));
  const old=new DatabaseSync(path.join(folder,'workspace.db'));
  old.exec(`CREATE TABLE notes(id TEXT PRIMARY KEY,title TEXT NOT NULL,color TEXT NOT NULL,x INTEGER,y INTEGER,width INTEGER DEFAULT 360,height INTEGER DEFAULT 480,pinned INTEGER DEFAULT 0);
    CREATE TABLE tasks(id TEXT PRIMARY KEY,note_id TEXT REFERENCES notes(id) ON DELETE CASCADE,title TEXT,position INTEGER,completed_at TEXT,created_at TEXT);
    INSERT INTO notes(id,title,color,x,y) VALUES('a','오늘 할 일','sage',100,200),('b','곧 할 일','sand',500,200),('c','한동안 할 일','slate',900,200);
    INSERT INTO tasks VALUES('1','a','오늘',0,NULL,'2026-12-01'),('2','b','곧',0,NULL,'2026-12-01'),('3','c','나중',0,NULL,'2026-12-01'),('4','c','지난 완료',1,'2026-12-02T10:00:00Z','2026-12-01');`);old.close();
  const w=new Workspace(folder);t.after(()=>w.close());assert.equal(w.state().notes.length,2);assert.equal(w.state().tasks.length,4);
  assert.equal(w.task('2').section,'soon');assert.equal(w.task('3').section,'later');assert.equal(w.task('3').note_id,'b');assert.equal(w.task('4').section,'done');assert.equal(w.task('4').completed_at,'2026-12-02T10:00:00Z');assert.equal(w.note('a').x,100);
  w.completeTask('4',false);assert.equal(w.task('4').note_id,'b');assert.equal(w.task('4').section,'later');
  const second=new Workspace(folder);assert.deepEqual(second.state(),w.state());second.close();
});
