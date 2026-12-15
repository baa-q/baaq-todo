use chrono::{DateTime, SecondsFormat, Utc};
use rusqlite::{params, types::ValueRef, Connection, Params};
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String { e.to_string() }
pub fn now() -> i64 { Utc::now().timestamp_millis() }
fn iso() -> String { Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true) }
fn id() -> String { Uuid::new_v4().to_string() }
pub fn string<'a>(p: &'a Value, key: &str) -> Result<&'a str> { p[key].as_str().ok_or_else(|| format!("잘못된 입력: {key}")) }
pub(crate) fn text(s: &str) -> Result<&str> { let s=s.trim(); if s.is_empty() || s.encode_utf16().count()>1000 {Err("1~1000자 이내로 입력해주세요.".into())} else {Ok(s)} }
pub struct Workspace { pub folder: PathBuf, pub db: Connection }
impl Workspace {
    pub fn open(folder: &Path) -> Result<Self> {
        std::fs::create_dir_all(folder).map_err(err)?;
        let folder=dunce::canonicalize(folder).map_err(err)?;
        let db=Connection::open(folder.join("workspace.db")).map_err(err)?;
        db.busy_timeout(std::time::Duration::from_secs(3)).map_err(err)?;
        db.execute_batch("PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY,title TEXT NOT NULL,color TEXT NOT NULL,x INTEGER,y INTEGER,width INTEGER NOT NULL DEFAULT 360,height INTEGER NOT NULL DEFAULT 480,pinned INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,title TEXT NOT NULL,position INTEGER NOT NULL,completed_at TEXT,created_at TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS tasks_note ON tasks(note_id,position);").map_err(err)?;
        let w=Self{folder,db};
        let count:i64=w.db.query_row("SELECT count(*) FROM notes",[],|r|r.get(0)).map_err(err)?;
        if count>0 {w.backup()?;}
        if count==0 { for (title,color) in [("오늘 할 일","sage"),("할 일","slate")] {w.exec("INSERT INTO notes(id,title,color) VALUES(?,?,?)",params![id(),title,color])?;} }
        w.migrate()?; w.init_recurrence()?; Ok(w)
    }
    pub fn backup(&self) -> Result<()> {
        let path=self.folder.join("workspace.before-tauri.db");
        if !path.exists() { self.db.backup(rusqlite::MAIN_DB,&path,None).map_err(err)?; }
        Ok(())
    }
    pub(crate) fn transaction<T>(&self, f: impl FnOnce()->Result<T>) -> Result<T> {
        self.db.execute_batch("BEGIN IMMEDIATE").map_err(err)?;
        match f(){Ok(v)=>{if let Err(e)=self.db.execute_batch("COMMIT"){let _=self.db.execute_batch("ROLLBACK");return Err(err(e));}Ok(v)},Err(e)=>{let _=self.db.execute_batch("ROLLBACK");Err(e)}}
    }
    pub fn rows(&self, sql:&str, args:impl Params) -> Result<Vec<Value>> {
        let mut stmt=self.db.prepare(sql).map_err(err)?;
        let names=stmt.column_names().iter().map(|s|s.to_string()).collect::<Vec<_>>();
        let rows=stmt.query_map(args,|row|{let mut object=Map::new();for (i,name) in names.iter().enumerate(){let value=match row.get_ref(i)? {ValueRef::Null=>Value::Null,ValueRef::Integer(n)=>json!(n),ValueRef::Real(n)=>json!(n),ValueRef::Text(s)=>json!(String::from_utf8_lossy(s)),ValueRef::Blob(_)=>Value::Null};object.insert(name.clone(),value);}Ok(Value::Object(object))}).map_err(err)?;
        rows.collect::<std::result::Result<Vec<_>,_>>().map_err(err)
    }
    pub(crate) fn exec(&self, sql:&str, args:impl Params)->Result<()> {self.db.execute(sql,args).map(|_|()).map_err(err)}
    pub fn note(&self, id:&str)->Result<Value>{self.rows("SELECT * FROM notes WHERE id=?",[id])?.into_iter().next().ok_or("포스트잇을 찾을 수 없습니다.".into())}
    pub fn task(&self, id:&str)->Result<Value>{self.rows("SELECT * FROM tasks WHERE id=?",[id])?.into_iter().next().ok_or("업무를 찾을 수 없습니다.".into())}
    pub fn state(&self)->Result<Value>{Ok(json!({"folder":self.folder.to_string_lossy(),"fontSize":self.font_size()?,"recurrences":self.list_recurrence()?,"missed":self.missed_summary()?,"notes":self.rows("SELECT * FROM notes ORDER BY rowid",[])?,"tasks":self.rows("SELECT * FROM tasks ORDER BY position,created_at",[])?}))}
    fn migrate(&self)->Result<()> {
        let version:i64=self.db.query_row("PRAGMA user_version",[],|r|r.get(0)).map_err(err)?;
        if version>2 {return Err("더 새로운 버전의 업무 데이터입니다.".into());}
        if version<1 {self.transaction(||{
            self.db.execute_batch("ALTER TABLE notes ADD COLUMN kind TEXT; ALTER TABLE tasks ADD COLUMN section TEXT; ALTER TABLE tasks ADD COLUMN restore_note_id TEXT; ALTER TABLE tasks ADD COLUMN restore_section TEXT;").map_err(err)?;
            let mut notes=self.rows("SELECT * FROM notes ORDER BY rowid",[])?;
            let today=notes.iter().find(|n|n["title"]=="오늘 할 일").unwrap_or(&notes[0]).clone();
            let backlog=if let Some(n)=notes.iter().find(|n|n["id"]!=today["id"]&&(n["title"]=="곧 할 일"||n["title"]=="할 일")).or_else(||notes.iter().find(|n|n["id"]!=today["id"])){n.clone()}else{let key=id();self.exec("INSERT INTO notes(id,title,color) VALUES(?,'할 일','slate')",[&key])?;self.note(&key)?};
            let a=string(&today,"id")?;let b=string(&backlog,"id")?;
            self.exec("UPDATE notes SET title='오늘 할 일',kind='today' WHERE id=?",[a])?;
            self.exec("UPDATE notes SET title='할 일',kind='backlog' WHERE id=?",[b])?;
            notes.push(backlog.clone());
            for task in self.rows("SELECT * FROM tasks",[])? {
                let destination=if task["note_id"]==a {a}else{b};
                let section=if destination==a {"todo"} else if task["note_id"]==b && backlog["title"]!="한동안 할 일" {"soon"}else{"later"};
                let done=!task["completed_at"].is_null();
                self.exec("UPDATE tasks SET note_id=?,section=?,restore_note_id=?,restore_section=? WHERE id=?",params![if done {a}else{destination},if done {"done"}else{section},if done{Some(destination)}else{None},if done{Some(section)}else{None},string(&task,"id")?])?;
            }
            self.exec("DELETE FROM notes WHERE id NOT IN (?,?)",params![a,b])?;
            self.db.execute_batch("PRAGMA user_version=1").map_err(err)
        })?;}
        if version<2 {self.transaction(||self.db.execute_batch("ALTER TABLE tasks ADD COLUMN due_at TEXT; ALTER TABLE tasks ADD COLUMN reminder_offsets TEXT NOT NULL DEFAULT '[]'; CREATE TABLE task_reminders(id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,offset_minutes INTEGER NOT NULL,fire_at INTEGER NOT NULL,handled_at INTEGER,outcome TEXT,UNIQUE(task_id,offset_minutes)); CREATE INDEX reminders_pending ON task_reminders(handled_at,fire_at); PRAGMA user_version=2;").map_err(err))?;}
        Ok(())
    }
    fn section(&self,note:&str,section:Option<&str>)->Result<String>{let n=self.note(note)?;let valid=if n["kind"]=="today" {vec!["todo","doing","done"]}else{vec!["soon","later"]};let section=section.unwrap_or(valid[0]);if !valid.contains(&section){return Err("카드에 맞는 항목을 선택해주세요.".into())}Ok(section.into())}
    pub fn add(&self,note:&str,title:&str,section:Option<&str>)->Result<String>{
        let section=self.section(note,section)?;let key=id();let timestamp=iso();let done=section=="done";
        self.exec("INSERT INTO tasks(id,note_id,title,position,completed_at,created_at,section,restore_note_id,restore_section) VALUES(?,?,?,(SELECT coalesce(max(position),-1)+1 FROM tasks WHERE note_id=? AND section=?),?,?,?,?,?)",params![key,note,text(title)?,note,section,if done{Some(&timestamp)}else{None},timestamp,section,if done{Some(note)}else{None},if done{Some("todo")}else{None}])?;Ok(key)
    }
    pub fn move_task(&self,key:&str,note:&str,before:Option<&str>,section:Option<&str>)->Result<()> {
        let task=self.task(key)?;let section=self.section(note,section)?;if before==Some(key){return Ok(())}
        let mut ids=self.rows("SELECT id FROM tasks WHERE note_id=? AND section=? AND id<>? ORDER BY position,created_at",params![note,section,key])?.into_iter().map(|v|v["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        let index=if let Some(b)=before {ids.iter().position(|s|s==b).ok_or("이동 위치가 변경되었습니다. 다시 시도해주세요.")?}else{ids.len()};ids.insert(index,key.into());
        self.transaction(||{
            let done=section=="done";let timestamp=iso();let completed=if done{Some(task["completed_at"].as_str().unwrap_or(&timestamp))}else{None};
            let restore_note=if done{Some(task["restore_note_id"].as_str().unwrap_or(string(&task,"note_id")?))}else{None};
            let restore_section=if done{Some(task["restore_section"].as_str().unwrap_or(string(&task,"section")?))}else{None};
            self.exec("UPDATE tasks SET note_id=?,section=?,completed_at=?,restore_note_id=?,restore_section=? WHERE id=?",params![note,section,completed,restore_note,restore_section,key])?;
            if !task["completed_at"].is_null()&&!done{let time=now();self.exec("UPDATE task_reminders SET handled_at=?,outcome='skipped' WHERE task_id=? AND handled_at IS NULL AND fire_at<=?",params![time,key,time])?;}
            for (i,key) in ids.iter().enumerate(){self.exec("UPDATE tasks SET position=? WHERE id=?",params![i as i64,key])?;}Ok(())
        })
    }
    pub fn complete(&self,key:&str,done:bool)->Result<()> {
        let task=self.task(key)?;if !task["completed_at"].is_null()==done{return Ok(())}
        if done{let n=self.rows("SELECT id FROM notes WHERE kind='today'",[])?;self.move_task(key,string(&n[0],"id")?,None,Some("done"))}
        else{self.move_task(key,task["restore_note_id"].as_str().unwrap_or(string(&task,"note_id")?),None,Some(task["restore_section"].as_str().unwrap_or("todo")))}
    }
    pub fn reminder(&self,key:&str,due:Option<&str>,offsets:&Value,time:i64)->Result<()> {
        let task=self.task(key)?;
        if due.is_none(){return self.transaction(||{self.exec("UPDATE tasks SET due_at=NULL,reminder_offsets='[]' WHERE id=?",[key])?;self.exec("DELETE FROM task_reminders WHERE task_id=?",[key])});}
        if !task["completed_at"].is_null(){return Err("완료를 취소한 뒤 알림을 설정해주세요.".into())}
        let values=offsets.as_array().ok_or("알림 시점을 하나 이상 선택해주세요.")?;
        let mut sorted=values.iter().map(|v|v.as_i64().ok_or("잘못된 알림 시점".to_string())).collect::<Result<Vec<_>>>()?;
        sorted.sort_by(|a,b|b.cmp(a));let count=sorted.len();sorted.dedup();
        if count==0||count!=sorted.len()||sorted.iter().any(|n|![1440,240,60,0].contains(n)){return Err("알림 시점을 하나 이상 선택해주세요.".into())}
        let due=due.unwrap();let date=DateTime::parse_from_rfc3339(due).map_err(err)?;let timestamp=date.timestamp_millis();
        if date.with_timezone(&Utc).to_rfc3339_opts(SecondsFormat::Millis,true)!=due{return Err("올바른 날짜와 시간을 입력해주세요.".into())}
        let encoded=serde_json::to_string(&sorted).map_err(err)?;
        if task["due_at"]==due && task["reminder_offsets"]==encoded{return Ok(())}
        if timestamp<=time{return Err("현재보다 이후의 날짜와 시간을 선택해주세요.".into())}
        self.transaction(||{
            if task["due_at"]!=due{self.exec("DELETE FROM task_reminders WHERE task_id=?",[key])?;}else{for row in self.rows("SELECT id,offset_minutes FROM task_reminders WHERE task_id=?",[key])?{if !sorted.contains(&row["offset_minutes"].as_i64().unwrap()){self.exec("DELETE FROM task_reminders WHERE id=?",[string(&row,"id")?])?;}}}
            for offset in sorted {let fire=timestamp-offset*60000;self.exec("INSERT OR IGNORE INTO task_reminders(id,task_id,offset_minutes,fire_at,handled_at,outcome) VALUES(?,?,?,?,?,?)",params![id(),key,offset,fire,if fire<time{Some(time)}else{None},if fire<time{Some("skipped")}else{None}])?;}
            self.exec("UPDATE tasks SET due_at=?,reminder_offsets=? WHERE id=?",params![due,encoded,key])
        })
    }
    pub fn due(&self,time:i64)->Result<Vec<Value>> {self.rows("SELECT r.*,t.title,t.note_id,t.due_at FROM task_reminders r JOIN tasks t ON t.id=r.task_id WHERE r.handled_at IS NULL AND r.fire_at<=? AND t.completed_at IS NULL ORDER BY r.fire_at,r.id",[time])}
    pub fn acknowledge(&self,rows:&[Value],latest:&str,time:i64)->Result<()> {self.transaction(||{for row in rows {let key=string(row,"id")?;self.exec("UPDATE task_reminders SET handled_at=?,outcome=? WHERE id=? AND handled_at IS NULL",params![time,if key==latest{"notified"}else{"superseded"},key])?;}Ok(())})}
    pub fn bounds(&self,key:&str,x:i32,y:i32,width:u32,height:u32)->Result<()>{self.exec("UPDATE notes SET x=?,y=?,width=?,height=? WHERE id=?",params![x,y,width,height,key])}
    pub fn action(&self,action:&str,p:&Value)->Result<Value>{
        match action {
            "state"=>return self.state(),
            "recurrence:missed-list"=>return Ok(json!(self.missed_list(p["through"].as_i64().ok_or("놓친 업무 목록을 다시 열어주세요.")?)?)),
            "recurrence:missed-resolve"=>return Ok(json!(self.missed_resolve(p)?)),
            "preferences:font"=>self.font_size_set(string(p,"size")?)?,
            "recurrence:preview"|"recurrence:save"|"recurrence:remove"|"recurrence:create-next"|"recurrence:preview-new"|"recurrence:add"|"recurrence:move"=>return self.recurrence_action(action,p),
            "task:add"=>return Ok(json!(self.add(string(p,"noteId")?,string(p,"title")?,p["section"].as_str())?)),
            "task:edit"=>{self.task(string(p,"id")?)?;self.exec("UPDATE tasks SET title=? WHERE id=?",params![text(string(p,"title")?)?,string(p,"id")?])?;},
            "task:delete"=>{self.task(string(p,"id")?)?;self.exec("DELETE FROM tasks WHERE id=?",[string(p,"id")?])?;},
            "task:complete"=>self.complete(string(p,"id")?,p["done"].as_bool().ok_or("잘못된 완료 상태")?)?,
            "task:move"=>self.move_task(string(p,"id")?,string(p,"noteId")?,p["beforeId"].as_str(),p["section"].as_str())?,
            "task:reminder"=>self.reminder(string(p,"id")?,p["dueAt"].as_str(),&p["offsets"],now())?,
            "note:update"=>{let key=string(p,"id")?;let n=self.note(key)?;let color=p["patch"]["color"].as_str().unwrap_or(string(&n,"color")?);if !["sage","sand","rose","blue","slate"].contains(&color){return Err("잘못된 색상입니다.".into())}let pinned=p["patch"]["pinned"].as_bool().map(i64::from).unwrap_or(n["pinned"].as_i64().unwrap_or(0));self.exec("UPDATE notes SET color=?,pinned=? WHERE id=?",params![color,pinned,key])?;},
            _=>return Err("지원하지 않는 작업입니다.".into())
        }Ok(Value::Null)
    }
}
