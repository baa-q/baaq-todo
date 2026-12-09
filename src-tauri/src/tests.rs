use super::db::*;
use serde_json::json;
use chrono::{DateTime, Utc, SecondsFormat};
use uuid::Uuid;
fn workspace()->Workspace{Workspace::open(&std::env::temp_dir().join(format!("baaq-test-{}",Uuid::new_v4()))).unwrap()}
fn note(w:&Workspace,index:usize)->String{w.state().unwrap()["notes"][index]["id"].as_str().unwrap().into()}
fn date(time:i64)->String{DateTime::<Utc>::from_timestamp_millis(time).unwrap().to_rfc3339_opts(SecondsFormat::Millis,true)}
#[test]
fn task_lifecycle_and_transaction_rollback(){
    let w=workspace();let a=note(&w,0);let b=note(&w,1);
    let x=w.add(&a,"첫 업무",None).unwrap();let y=w.add(&b,"둘째 업무",Some("later")).unwrap();
    w.move_task(&x,&b,Some(&y),Some("later")).unwrap();
    let tasks=w.state().unwrap()["tasks"].as_array().unwrap().clone();assert_eq!(tasks[0]["id"],x);
    assert!(w.move_task(&x,&b,Some("invalid"),Some("later")).is_err());assert_eq!(w.task(&x).unwrap()["section"],"later");
    assert!(w.add(&b,"bad",Some("doing")).is_err());assert!(w.add(&a,"  ",None).is_err());
    w.complete(&x,true).unwrap();assert_eq!(w.task(&x).unwrap()["note_id"],a);assert_eq!(w.task(&x).unwrap()["section"],"done");
    w.complete(&x,false).unwrap();assert_eq!(w.task(&x).unwrap()["note_id"],b);assert_eq!(w.task(&x).unwrap()["section"],"later");
    w.move_task(&x,&a,None,Some("doing")).unwrap();w.complete(&x,true).unwrap();w.complete(&x,false).unwrap();assert_eq!(w.task(&x).unwrap()["section"],"doing");
    w.action("note:update",&json!({"id":a,"patch":{"color":"rose","pinned":true}})).unwrap();w.bounds(&a,-120,45,400,500).unwrap();
    w.action("task:edit",&json!({"id":x,"title":"복사할 제목"})).unwrap();
    let reopened=Workspace::open(&w.folder).unwrap();assert_eq!(w.state().unwrap(),reopened.state().unwrap());assert_eq!(reopened.note(&a).unwrap()["x"],-120);assert_eq!(reopened.task(&x).unwrap()["title"],"복사할 제목");
    assert!(w.folder.join("workspace.before-tauri.db").exists());
    w.action("task:delete",&json!({"id":x})).unwrap();assert!(w.task(&x).is_err());
}
#[test]
fn legacy_three_cards_preserved(){
    let folder=std::env::temp_dir().join(format!("baaq-legacy-{}",Uuid::new_v4()));std::fs::create_dir_all(&folder).unwrap();
    let db=rusqlite::Connection::open(folder.join("workspace.db")).unwrap();
    db.execute_batch("CREATE TABLE notes(id TEXT PRIMARY KEY,title TEXT NOT NULL,color TEXT NOT NULL,x INTEGER,y INTEGER,width INTEGER DEFAULT 360,height INTEGER DEFAULT 480,pinned INTEGER DEFAULT 0); CREATE TABLE tasks(id TEXT PRIMARY KEY,note_id TEXT REFERENCES notes(id) ON DELETE CASCADE,title TEXT,position INTEGER,completed_at TEXT,created_at TEXT); INSERT INTO notes(id,title,color,x,y) VALUES('a','오늘 할 일','sage',100,200),('b','곧 할 일','sand',500,200),('c','한동안 할 일','slate',900,200); INSERT INTO tasks VALUES('1','a','오늘',0,NULL,'2026-12-01'),('2','b','곧',0,NULL,'2026-12-01'),('3','c','나중',0,NULL,'2026-12-01'),('4','c','지난 완료',1,'2026-12-02T10:00:00Z','2026-12-01');").unwrap();drop(db);
    let w=Workspace::open(&folder).unwrap();let state=w.state().unwrap();assert_eq!(state["notes"].as_array().unwrap().len(),2);assert_eq!(state["tasks"].as_array().unwrap().len(),4);
    assert_eq!(w.task("2").unwrap()["section"],"soon");assert_eq!(w.task("3").unwrap()["section"],"later");assert_eq!(w.task("4").unwrap()["completed_at"],"2026-12-02T10:00:00Z");
    w.complete("4",false).unwrap();assert_eq!(w.task("4").unwrap()["note_id"],"b");assert_eq!(w.task("4").unwrap()["section"],"later");assert_eq!(w.note("a").unwrap()["x"],100);
    let backup=rusqlite::Connection::open(folder.join("workspace.before-tauri.db")).unwrap();let count:i64=backup.query_row("SELECT count(*) FROM notes",[],|r|r.get(0)).unwrap();assert_eq!(count,3);
}
#[test]
fn reminders_boundaries_receipts_and_late_collapse(){
    let w=workspace();let key=w.add(&note(&w,0),"알림",None).unwrap();let base=1893456000000_i64;let due=base+2*86400000;
    w.reminder(&key,Some(&date(due)),&json!([1440,240,60,0]),base).unwrap();
    for offset in [1440,240,60,0]{let fire=due-offset*60000;assert!(w.due(fire-1).unwrap().is_empty());let rows=w.due(fire).unwrap();assert_eq!(rows.len(),1);w.acknowledge(&rows,string(&rows[0],"id").unwrap(),fire).unwrap();assert!(w.due(fire).unwrap().is_empty());}
    let reopened=Workspace::open(&w.folder).unwrap();assert!(reopened.due(due+86400000).unwrap().is_empty());
    w.reminder(&key,Some(&date(due+86400000)),&json!([1440,240,60,0]),base).unwrap();let rows=w.due(due+90000000).unwrap();assert_eq!(rows.len(),4);w.acknowledge(&rows,string(rows.last().unwrap(),"id").unwrap(),due+90000000).unwrap();assert!(w.due(due+90000000).unwrap().is_empty());
    assert_eq!(w.rows("SELECT * FROM task_reminders WHERE outcome='superseded'",[]).unwrap().len(),3);
}
#[test]
fn reminder_validation_and_completion(){
    let w=workspace();let key=w.add(&note(&w,0),"알림",None).unwrap();let base=now();let due=base+7200000;
    w.reminder(&key,Some(&date(due)),&json!([1440,240,60,0]),base).unwrap();assert!(w.due(base).unwrap().is_empty());
    let rows=w.due(due-3600000).unwrap();w.acknowledge(&rows,string(&rows[0],"id").unwrap(),due-3600000).unwrap();
    w.reminder(&key,Some(&date(due)),&json!([0,60,240,1440]),due-3599999).unwrap();assert!(w.due(due-3599999).unwrap().is_empty());
    for offsets in [json!([]),json!([5]),json!([0,0])]{assert!(w.reminder(&key,Some(&date(due)),&offsets,base).is_err());}
    assert!(w.reminder(&key,Some("invalid"),&json!([0]),base).is_err());assert!(w.reminder(&key,Some(&date(base-1)),&json!([0]),base).is_err());
    w.complete(&key,true).unwrap();assert!(w.due(due+86400000).unwrap().is_empty());
    w.db.execute("UPDATE task_reminders SET fire_at=? WHERE task_id=? AND offset_minutes=0",rusqlite::params![base-1000,key]).unwrap();w.complete(&key,false).unwrap();assert!(w.due(now()).unwrap().is_empty());
    w.reminder(&key,None,&json!([]),base).unwrap();assert!(w.task(&key).unwrap()["due_at"].is_null());assert!(w.rows("SELECT * FROM task_reminders",[]).unwrap().is_empty());
}
#[test]
fn electron_database_compatibility(){
    let Some(path)=std::env::var_os("BAAQ_COMPAT_FIXTURE") else{return;};let w=Workspace::open(std::path::Path::new(&path)).unwrap();
    let expected:serde_json::Value=serde_json::from_slice(&std::fs::read(w.folder.join("expected.json")).unwrap()).unwrap();let state=w.state().unwrap();assert_eq!(state["notes"],expected["notes"]);assert_eq!(state["tasks"],expected["tasks"]);
}
