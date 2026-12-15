use chrono::{DateTime, Datelike, Days, Local, NaiveDate, NaiveTime, TimeZone, Utc};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use crate::db::{now, string, Result, Workspace};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    kind: String,
    time: String,
    #[serde(default)] weekday: u32, // Monday = 0
    #[serde(default)] month: u32, // 1–3 within quarter; 1–12 for yearly
    #[serde(default)] mode: String,
    #[serde(default)] day: u32,
    #[serde(default)] ordinal: u32,
}
impl Rule {
    pub fn read(value: &Value) -> Result<Self> {
        let rule: Self = serde_json::from_value(value.clone()).map_err(|_|"주기 설정을 확인해주세요.")?;
        let calendar = match rule.kind.as_str() {
            "daily" => true,
            "weekly" => rule.weekday <= 6,
            "monthly" | "quarterly" | "yearly" => {
                let valid_month=match rule.kind.as_str(){
                    "quarterly"=>(1..=3).contains(&rule.month),
                    "yearly"=>(1..=12).contains(&rule.month),
                    _=>true,
                };
                valid_month && match rule.mode.as_str() {
                        "day" => {
                            let limit=if rule.kind=="yearly"{
                                match rule.month {2=>29,4|6|9|11=>30,_=>31}
                            }else{31};
                            (1..=limit).contains(&rule.day)
                        },
                        "ordinal" => (1..=5).contains(&rule.ordinal) && rule.weekday <= 6,
                        _ => false,
                    }
            },
            _ => false,
        };
        if !calendar || rule.time.len()!=5 || NaiveTime::parse_from_str(&rule.time, "%H:%M").is_err(){
            return Err("주기와 생성 시간을 확인해주세요.".into());
        }
        Ok(rule)
    }
    fn same_schedule(&self, other:&Self)->bool {
        if self.kind!=other.kind || self.time!=other.time{return false;}
        match self.kind.as_str() {
            "daily"=>true,
            "weekly"=>self.weekday==other.weekday,
            "monthly"|"quarterly"|"yearly"=>
                (self.kind=="monthly" || self.month==other.month) && self.mode==other.mode &&
                if self.mode=="day" {self.day==other.day} else {self.ordinal==other.ordinal && self.weekday==other.weekday},
            _=>false,
        }
    }
    fn matches(&self, d: NaiveDate) -> bool {
        let weekday = d.weekday().num_days_from_monday();
        match self.kind.as_str() {
            "daily"=>true,
            "weekly"=>weekday==self.weekday,
            "monthly"|"quarterly"|"yearly"=>{
                if self.kind=="quarterly" && d.month0()%3+1 != self.month {return false;}
                if self.kind=="yearly" && d.month()!=self.month{return false;}
                if self.mode=="day" {d.day()==self.day}
                else {weekday==self.weekday && (d.day()-1)/7+1==self.ordinal}
            }
            _=>false,
        }
    }
    pub fn next<T:TimeZone>(&self, tz:&T, after:i64)->Result<i64>{
        let start=DateTime::<Utc>::from_timestamp_millis(after).ok_or("잘못된 기준 시간")?.with_timezone(tz).date_naive();
        let clock=NaiveTime::parse_from_str(&self.time,"%H:%M").map_err(|e|e.to_string())?;
        // The 5th weekday or 31st may not exist in some months. Skip those months.
        let horizon=if self.kind=="yearly"{366*64}else{1500};
        for offset in 0..=horizon{
            let Some(d)=start.checked_add_days(Days::new(offset)) else {break};
            if self.matches(d){
                if let Some(stamp)=tz.from_local_datetime(&d.and_time(clock)).earliest(){
                    if stamp.timestamp_millis()>after {return Ok(stamp.timestamp_millis());}
                }
            }
        }
        Err("다가오는 회차가 없습니다. 날짜를 바꿔주세요.".into())
    }
    fn title<T:TimeZone>(&self,tz:&T, at:i64,name:&str)->Result<String>{
        let d=DateTime::<Utc>::from_timestamp_millis(at).ok_or("잘못된 예정 시간")?.with_timezone(tz).date_naive();
        let first=d.with_day(1).unwrap().weekday().num_days_from_monday();
        let period=match self.kind.as_str(){
            "daily"=>format!("{}년 {}월 {}일",d.year(),d.month(),d.day()),
            "weekly"=>format!("{}년 {}월 {}째주",d.year(),d.month(),(d.day()-1+first)/7+1),
            "monthly"=>format!("{}년 {}월",d.year(),d.month()),
            "yearly"=>format!("{}년",d.year()),
            _=>format!("{}년 {}분기",d.year(),d.month0()/3+1),
        };
        let prefix=format!("{period} - ");
        let mut result=prefix.clone();
        let mut used=prefix.encode_utf16().count();
        for c in name.chars(){
            used+=c.len_utf16();
            if used>1000 {break;}
            result.push(c);
        }
        Ok(result)
    }
}
impl Workspace {
    pub fn init_recurrence(&self)->Result<()> {
        self.transaction(||{
        self.db.execute_batch("CREATE TABLE IF NOT EXISTS task_recurrence(
            source_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
            rule TEXT NOT NULL, next_at INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS recurrence_next_at ON task_recurrence(next_at);
            CREATE TABLE IF NOT EXISTS recurrence_missed(id INTEGER PRIMARY KEY AUTOINCREMENT,
                source_id TEXT NOT NULL REFERENCES task_recurrence(source_id) ON DELETE CASCADE,
                fire_at INTEGER NOT NULL, title TEXT NOT NULL, UNIQUE(source_id,fire_at));
            CREATE TABLE IF NOT EXISTS todo_preferences(key TEXT PRIMARY KEY, value TEXT NOT NULL);").map_err(|e|e.to_string())?;
        if !self.rows("PRAGMA table_info(task_recurrence)",[])?.iter().any(|column|column["name"]=="title") {
            self.db.execute_batch("CREATE TABLE task_recurrence_new(source_id TEXT PRIMARY KEY,rule TEXT NOT NULL,next_at INTEGER NOT NULL,title TEXT NOT NULL);
                INSERT INTO task_recurrence_new SELECT r.source_id,r.rule,r.next_at,t.title FROM task_recurrence r JOIN tasks t ON t.id=r.source_id;
                CREATE TABLE recurrence_missed_new(id INTEGER PRIMARY KEY AUTOINCREMENT,source_id TEXT NOT NULL REFERENCES task_recurrence_new(source_id) ON DELETE CASCADE,fire_at INTEGER NOT NULL,title TEXT NOT NULL,UNIQUE(source_id,fire_at));
                INSERT INTO recurrence_missed_new SELECT m.id,m.source_id,m.fire_at,m.title FROM recurrence_missed m JOIN task_recurrence_new n ON n.source_id=m.source_id;
                DROP TABLE recurrence_missed;
                DROP TABLE task_recurrence;
                ALTER TABLE task_recurrence_new RENAME TO task_recurrence;
                ALTER TABLE recurrence_missed_new RENAME TO recurrence_missed;
                CREATE INDEX recurrence_next_at ON task_recurrence(next_at);").map_err(|e|e.to_string())?;
        }
        if !self.rows("PRAGMA table_info(task_recurrence)",[])?.iter().any(|column|column["name"]=="display_position") {
            self.exec("ALTER TABLE task_recurrence ADD COLUMN display_position INTEGER",[])?;
        }
        self.exec("CREATE INDEX IF NOT EXISTS recurrence_task_title ON tasks(title)",[])?;
        if self.rows("SELECT value FROM todo_preferences WHERE key='recurrence_calendar_cursor'",[])?.is_empty(){
            let current=now();
            // Undo future jumps made by older versions after manual creation. Past, unhandled events keep their existing queue behavior.
            for row in self.rows("SELECT source_id,rule,next_at FROM task_recurrence WHERE next_at>?",[current])?{
                let rule=Rule::read(&serde_json::from_str(string(&row,"rule")?).map_err(|e|e.to_string())?)?;
                let next=rule.next(&Local,current)?;
                if row["next_at"].as_i64().is_some_and(|stored|stored>next){
                    self.exec("UPDATE task_recurrence SET next_at=? WHERE source_id=?",params![next,string(&row,"source_id")?])?;
                }
            }
            self.exec("INSERT INTO todo_preferences(key,value) VALUES('recurrence_calendar_cursor','1')",[])?;
        }
        self.exec("UPDATE tasks SET section='soon' WHERE section='recurring'",[])?;
        self.exec("UPDATE tasks SET restore_section='soon' WHERE restore_section='recurring'",[])?;
        Ok(())
        })
    }
    pub fn list_recurrence(&self)->Result<Vec<Value>>{
        self.rows("SELECT source_id,rule,next_at,title FROM task_recurrence ORDER BY display_position IS NULL,display_position,next_at,source_id",[])
    }
    pub fn font_size(&self)->Result<String>{
        Ok(self.rows("SELECT value FROM todo_preferences WHERE key='font_size'",[])?.first().and_then(|v|v["value"].as_str()).unwrap_or("normal").to_string())
    }
    pub fn font_size_set(&self,size:&str)->Result<()>{
        if !["x-small","small","normal","large","x-large"].contains(&size){return Err("글씨 크기를 선택해주세요.".into());}
        self.exec("INSERT INTO todo_preferences(key,value) VALUES('font_size',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[size])
    }
    pub fn recurrence_action(&self, action:&str, p:&Value)->Result<Value>{
        if matches!(action,"recurrence:preview-new"|"recurrence:add") {
            let name=crate::db::text(string(p,"title")?)?;
            let rule=Rule::read(&p["rule"])?;
            let next=rule.next(&Local,now())?;
            let title=rule.title(&Local,next,name)?;
            if action=="recurrence:add"{
                let id=uuid::Uuid::new_v4().to_string();
                self.exec("INSERT INTO task_recurrence(source_id,rule,next_at,title) VALUES(?,?,?,?)",
                    params![id,serde_json::to_string(&rule).map_err(|e|e.to_string())?,next,name])?;
                return Ok(json!({"id":id,"nextAt":next,"title":title}));
            }
            return Ok(json!({"nextAt":next,"title":title}));
        }
        let source=string(p,"id")?;
        if action=="recurrence:move"{
            return self.transaction(||{
                let mut rules=self.list_recurrence()?;
                let index=rules.iter().position(|row|row["source_id"].as_str()==Some(source))
                    .ok_or("반복 설정을 찾을 수 없습니다.")?;
                if let Some(target)=p["target"].as_str(){
                    let after=p["after"].as_bool().ok_or("이동 위치를 확인해주세요.")?;
                    if target==source{return Ok(Value::Null);}
                    let item=rules.remove(index);
                    let at=rules.iter().position(|row|row["source_id"].as_str()==Some(target))
                        .ok_or("이동할 위치를 찾을 수 없습니다.")?;
                    rules.insert(at+usize::from(after),item);
                }else{
                    let delta=p["delta"].as_i64().filter(|d|[-1,1].contains(d)).ok_or("이동 방향을 확인해주세요.")?;
                    let target=index as i64+delta;
                    if target<0 || target>=rules.len() as i64{return Ok(Value::Null);}
                    rules.swap(index,target as usize);
                }
                for (position,row) in rules.iter().enumerate(){
                    self.exec("UPDATE task_recurrence SET display_position=? WHERE source_id=?",
                        params![position as i64,string(row,"source_id")?])?;
                }
                Ok(Value::Null)
            });
        }
        if action=="recurrence:remove"{
            self.exec("DELETE FROM task_recurrence WHERE source_id=?",[source])?;
            return Ok(Value::Null);
        }
        if action=="recurrence:create-next" {
            return self.create_next(&Local,source,now());
        }
        let rule=Rule::read(&p["rule"])?;
        let saved=self.rows("SELECT rule,next_at,title FROM task_recurrence WHERE source_id=?",[source])?;
        let next=match saved.first() {
            Some(row) if row["rule"].as_str().and_then(|s|serde_json::from_str::<Rule>(s).ok()).is_some_and(|old|old.same_schedule(&rule)) => row["next_at"].as_i64().ok_or("잘못된 예정 시간")?,
            _=>rule.next(&Local,now())?,
        };
        let name=match saved.first(){Some(row)=>string(row,"title")?.to_string(),None=>string(&self.task(source)?,"title")?.to_string()};
        let name=if let Some(title)=p["title"].as_str(){crate::db::text(title)?.to_string()}else{name};
        let title=rule.title(&Local,next,&name)?;
        if action=="recurrence:save"{
            self.exec("INSERT INTO task_recurrence(source_id,rule,next_at,title) VALUES(?,?,?,?)
                ON CONFLICT(source_id) DO UPDATE SET rule=excluded.rule,next_at=excluded.next_at,title=excluded.title",
                params![source,serde_json::to_string(&rule).map_err(|e|e.to_string())?,next,name])?;
        }
        Ok(json!({"nextAt":next,"title":title}))
    }
    pub fn missed_summary(&self)->Result<Value> {
        Ok(self.rows("SELECT count(*) AS count,coalesce(max(id),0) AS through FROM recurrence_missed",[])?.remove(0))
    }
    pub fn missed_list(&self,through:i64)->Result<Vec<Value>> {
        self.rows("SELECT id,fire_at,title FROM recurrence_missed WHERE id<=? ORDER BY fire_at,id",[through])
    }
    fn spawn_card(&self,title:&str,automatic:bool)->Result<String> {
        let (kind,section)=if automatic {("today","todo")} else {("backlog","soon")};
        let notes=self.rows("SELECT id FROM notes WHERE kind=? LIMIT 1",[kind])?;
        let note=notes.first().ok_or("할 일 포스트잇을 찾을 수 없습니다.")?;
        self.add(string(note,"id")?,title,Some(section))
    }
    fn has_occurrence(&self,title:&str)->Result<bool>{
        Ok(!self.rows("SELECT 1 FROM tasks WHERE title=? LIMIT 1",[title])?.is_empty())
    }
    fn create_next<T:TimeZone>(&self,tz:&T,source:&str,time:i64)->Result<Value>{
        self.transaction(|| {
            let rows=self.rows("SELECT rule,title FROM task_recurrence WHERE source_id=?",[source])?;
            let row=rows.first().ok_or("먼저 주기를 저장해주세요.")?;
            let rule=Rule::read(&serde_json::from_str(string(row,"rule")?).map_err(|e|e.to_string())?)?;
            let name=string(row,"title")?;
            let mut at=rule.next(tz,time)?;
            loop {
                let title=rule.title(tz,at,name)?;
                if !self.has_occurrence(&title)?{
                    let id=self.spawn_card(&title,false)?;
                    return Ok(json!({"id":id,"title":title,"at":at}));
                }
                at=rule.next(tz,at)?;
            }
        })
    }
    pub fn missed_resolve(&self,p:&Value)->Result<usize> {
        let through=p["through"].as_i64().filter(|v|*v>0).ok_or("놓친 업무 목록을 다시 열어주세요.")?;
        let kind=string(p,"kind")?;
        let selected=if kind=="selected"{
            p["ids"].as_array().ok_or("생성할 업무를 선택해주세요.")?.iter()
                .map(|v|v.as_i64().ok_or_else(||"잘못된 회차 번호".to_string()))
                .collect::<Result<std::collections::HashSet<_>>>()?
        }else{std::collections::HashSet::new()};
        if !matches!(kind,"all"|"skip"|"selected") || kind=="selected"&&selected.is_empty(){
            return Err("생성할 업무를 선택해주세요.".into());
        }
        self.transaction(||{
            let mut created=0;
            if kind!="skip" {
                for row in self.rows("SELECT id,title FROM recurrence_missed WHERE id<=? ORDER BY fire_at,id",[through])?{
                    if kind=="all" || row["id"].as_i64().is_some_and(|id|selected.contains(&id)){
                        let title=string(&row,"title")?;
                        if !self.has_occurrence(title)?{
                            self.spawn_card(title,false)?;
                            created+=1;
                        }
                    }
                }
            }
            self.exec("DELETE FROM recurrence_missed WHERE id<=?",[through])?;
            Ok(created)
        })
    }
    pub fn tick_recurrence<T:TimeZone>(&self,tz:&T,previous:Option<i64>,time:i64)->Result<(usize,bool)>{
        let cutoff=previous.filter(|p| time>=*p && time-*p<=5000).unwrap_or(time);
        self.transaction(||{
            let due=self.rows("SELECT source_id,rule,next_at,title FROM task_recurrence WHERE next_at<=? ORDER BY next_at,source_id",[time])?;
            let mut created=0;let mut changed=false;
            for row in due{
                let source=string(&row,"source_id")?;
                let data:Value=serde_json::from_str(string(&row,"rule")?).map_err(|e|e.to_string())?;
                let rule=Rule::read(&data)?;
                let next=rule.next(tz,time)?;
                let at=row["next_at"].as_i64().ok_or("잘못된 예정 시간")?;
                let mut missed_at=at;
                while missed_at<=cutoff{
                    let title=rule.title(tz,missed_at,string(&row,"title")?)?;
                    if !self.has_occurrence(&title)?{
                        self.exec("INSERT OR IGNORE INTO recurrence_missed(source_id,fire_at,title) VALUES(?,?,?)",params![source,missed_at,title])?;
                    }
                    missed_at=rule.next(tz,missed_at)?;
                }
                if at>cutoff{
                    let title=rule.title(tz,at,string(&row,"title")?)?;
                    if !self.has_occurrence(&title)?{
                        self.spawn_card(&title,true)?;
                        created+=1;
                    }
                }
                self.exec("UPDATE task_recurrence SET next_at=? WHERE source_id=?",params![next,source])?;
                changed=true;
            }
            Ok((created,changed))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn at(day:&str)->i64 {DateTime::parse_from_rfc3339(day).unwrap().timestamp_millis()}
    #[test]
    fn previews_cover_daily_weekly_monthly_quarterly_and_skip_invalid_days(){
        let cases=[
          (json!({"kind":"daily","time":"09:00"}),"2026-12-14T09:00:00Z","2026년 12월 14일 - 점검"),
          (json!({"kind":"weekly","weekday":0,"time":"09:00"}),"2026-12-14T09:00:00Z","2026년 12월 3째주 - 점검"),
          (json!({"kind":"monthly","mode":"day","day":31,"time":"09:00"}),"2026-12-31T09:00:00Z","2026년 12월 - 점검"),
          (json!({"kind":"monthly","mode":"ordinal","weekday":4,"ordinal":2,"time":"09:00"}),"2027-01-08T09:00:00Z","2027년 1월 - 점검"),
          (json!({"kind":"quarterly","month":2,"mode":"ordinal","weekday":4,"ordinal":2,"time":"09:00"}),"2027-02-12T09:00:00Z","2027년 1분기 - 점검"),
          (json!({"kind":"quarterly","month":2,"mode":"day","day":31,"time":"09:00"}),"2027-05-31T09:00:00Z","2027년 2분기 - 점검"),
          (json!({"kind":"yearly","month":2,"mode":"day","day":29,"time":"09:00"}),"2028-02-29T09:00:00Z","2028년 - 점검"),
          (json!({"kind":"yearly","month":2,"mode":"ordinal","weekday":2,"ordinal":5,"time":"09:00"}),"2040-02-29T09:00:00Z","2040년 - 점검"),
        ];
        for (value,next,title) in cases{
            let r=Rule::read(&value).unwrap();assert_eq!(r.next(&Utc,at("2026-12-14T08:00:00Z")).unwrap(),at(next));
            assert_eq!(r.title(&Utc,at(next),"점검").unwrap(),title);
        }
        assert!(Rule::read(&json!({"kind":"weekly","weekday":7,"time":"24:00"})).is_err());
        assert!(Rule::read(&json!({"kind":"yearly","month":2,"mode":"day","day":30,"time":"09:00"})).is_err());
    }
    #[test]
    fn display_order_survives_reopening_without_rescheduling(){
        let dir=std::env::temp_dir().join(format!("baaq-order-{}",uuid::Uuid::new_v4()));
        let w=Workspace::open(&dir).unwrap();
        let rule=json!({"kind":"daily","time":"09:00"}).to_string();
        for (id,next) in [("a",10),("b",20),("c",30)] {
            w.exec("INSERT INTO task_recurrence(source_id,rule,next_at,title) VALUES(?,?,?,?)",params![id,rule,next,id]).unwrap();
        }
        let original_at=at("2026-12-16T09:00:00Z");
        w.exec("UPDATE task_recurrence SET next_at=? WHERE source_id='a'",[original_at]).unwrap();
        w.recurrence_action("recurrence:save",&json!({"id":"a","rule":{"kind":"daily","time":"09:00","mode":"day","month":1},"title":"renamed"})).unwrap();
        let a=w.list_recurrence().unwrap().pop().unwrap();
        assert_eq!(a["title"],"renamed");
        assert_eq!(a["next_at"],original_at);
        w.exec("UPDATE task_recurrence SET next_at=10 WHERE source_id='a'",[]).unwrap();
        let initial=w.list_recurrence().unwrap();
        w.recurrence_action("recurrence:move",&json!({"id":"a","delta":-1})).unwrap();
        assert_eq!(w.list_recurrence().unwrap(),initial);
        assert!(w.recurrence_action("recurrence:move",&json!({"id":"a","delta":2})).is_err());
        w.recurrence_action("recurrence:move",&json!({"id":"c","delta":-1})).unwrap();
        w.recurrence_action("recurrence:move",&json!({"id":"a","target":"c","after":true})).unwrap();
        drop(w);
        let w=Workspace::open(&dir).unwrap();
        assert_eq!(w.list_recurrence().unwrap(),vec![initial[2].clone(),initial[0].clone(),initial[1].clone()]);
        w.exec("UPDATE task_recurrence SET next_at=40 WHERE source_id='c'",[]).unwrap();
        w.exec("INSERT INTO task_recurrence(source_id,rule,next_at,title) VALUES('d',?,1,'d')",[rule]).unwrap();
        let rows=w.list_recurrence().unwrap();
        assert_eq!(rows.iter().map(|r|r["source_id"].as_str().unwrap()).collect::<Vec<_>>(),["c","a","b","d"]);
        drop(w);
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn restores_upcoming_calendar_cursor_for_old_manual_jumps(){
        let dir=std::env::temp_dir().join(format!("baaq-cursor-{}",uuid::Uuid::new_v4()));
        let w=Workspace::open(&dir).unwrap();
        let raw=json!({"kind":"weekly","weekday":0,"time":"09:00"});
        let rule=Rule::read(&raw).unwrap();
        let current=now();
        let expected=rule.next(&Local,current).unwrap();
        let jumped=rule.next(&Local,expected).unwrap();
        for (id,cursor) in [("legacy",jumped),("due",current-1000)]{
            w.exec("INSERT INTO task_recurrence(source_id,rule,next_at,title) VALUES(?,?,?,?)",params![id,raw.to_string(),cursor,id]).unwrap();
        }
        w.exec("DELETE FROM todo_preferences WHERE key='recurrence_calendar_cursor'",[]).unwrap();
        drop(w);
        let w=Workspace::open(&dir).unwrap();
        let rows=w.list_recurrence().unwrap();
        assert_eq!(rows[0]["next_at"],current-1000);
        assert_eq!(rows[1]["next_at"],expected);
        drop(w);
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn startup_skips_all_missed_occurrences_and_live_tick_creates_only_once(){
        let dir=std::env::temp_dir().join(format!("baaq-recurrence-{}",uuid::Uuid::new_v4()));
        let w=Workspace::open(&dir).unwrap();
        let state=w.state().unwrap();
        let note=string(&state["notes"][0],"id").unwrap();
        let id=w.add(note,"주간보고",Some("todo")).unwrap();
        let seed=at("2026-12-07T09:00:00Z");
        w.exec("INSERT INTO task_recurrence(source_id,rule,next_at,title) VALUES(?,?,?,'주간보고')",params![id,json!({"kind":"weekly","weekday":0,"time":"09:00"}).to_string(),seed]).unwrap();
        w.complete(&id,true).unwrap();
        let start=at("2026-12-21T08:00:00Z");
        assert_eq!(w.tick_recurrence(&Utc,None,start).unwrap().0,0);
        assert_eq!(w.state().unwrap()["tasks"].as_array().unwrap().len(),1);
        let live=at("2026-12-21T09:00:00Z");
        assert_eq!(w.tick_recurrence(&Utc,Some(live-1000),live).unwrap().0,1);
        assert_eq!(w.tick_recurrence(&Utc,Some(live-1000),live).unwrap().0,0);
        let state=w.state().unwrap();
        let next=state["tasks"].as_array().unwrap().iter().find(|v|v["id"]!=id).unwrap();
        assert_eq!(next["title"],"2026년 12월 4째주 - 주간보고");
        assert_eq!(next["section"],"todo");
        assert_eq!(next["note_id"],note);
        let upcoming=at("2026-12-28T09:00:00Z");
        let early=w.create_next(&Utc,&id,live).unwrap();
        assert_eq!(early["at"],upcoming);
        assert_eq!(w.list_recurrence().unwrap()[0]["next_at"],upcoming);
        let generated=string(&early,"id").unwrap();
        let card=w.task(generated).unwrap();
        assert_eq!(card["section"],"soon");
        assert_eq!(w.note(string(&card,"note_id").unwrap()).unwrap()["kind"],"backlog");
        w.complete(generated,true).unwrap();
        assert_eq!(w.task(generated).unwrap()["section"],"done");
        let later=w.create_next(&Utc,&id,live).unwrap();
        assert_eq!(later["at"],at("2027-01-04T09:00:00Z"));
        w.action("task:delete",&json!({"id":generated})).unwrap();
        let recreated=w.create_next(&Utc,&id,live).unwrap();
        assert_eq!(recreated["at"],upcoming);
        assert_eq!(recreated["title"],early["title"]);
        assert_eq!(w.tick_recurrence(&Utc,Some(upcoming-1000),upcoming).unwrap().0,0);
        assert!(next["due_at"].is_null());
        let resume=at("2026-12-28T09:00:03Z");
        assert_eq!(w.tick_recurrence(&Utc,Some(live),resume).unwrap().0,0);
        let summary=w.missed_summary().unwrap();
        assert_eq!(summary["count"],2);
        let through=summary["through"].as_i64().unwrap();
        let rows=w.missed_list(through).unwrap();
        let kept=&rows[1];
        assert_eq!(w.missed_resolve(&json!({"through":through,"kind":"selected","ids":[kept["id"]]})).unwrap(),1);
        assert!(w.state().unwrap()["tasks"].as_array().unwrap().iter().any(|t| t["title"]==kept["title"] && t["section"]=="soon"));
        assert_eq!(w.missed_summary().unwrap()["count"],0);
        assert_eq!(w.missed_resolve(&json!({"through":through,"kind":"all"})).unwrap(),0);
        w.font_size_set("x-large").unwrap();
        drop(w);
        let w=Workspace::open(&dir).unwrap();
        assert_eq!(w.font_size().unwrap(),"x-large");
        assert_eq!(w.list_recurrence().unwrap().len(),1);
        w.action("task:delete",&json!({"id":id})).unwrap();
        assert_eq!(w.list_recurrence().unwrap().len(),1);
        let future=w.list_recurrence().unwrap()[0]["next_at"].as_i64().unwrap();
        assert!(w.create_next(&Utc,&id,future-1000).is_ok());
        w.recurrence_action("recurrence:remove",&json!({"id":id})).unwrap();
        assert!(w.list_recurrence().unwrap().is_empty());
        drop(w);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
