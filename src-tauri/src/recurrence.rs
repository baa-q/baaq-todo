use chrono::{DateTime, Datelike, Days, Local, NaiveDate, NaiveTime, TimeZone, Utc};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use crate::db::{now, string, Result, Workspace};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    kind: String,
    time: String,
    #[serde(default)] weekday: u32, // Monday = 0
    #[serde(default)] month: u32, // 1–3 within quarter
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
            "monthly" | "quarterly" => {
                (rule.kind == "monthly" || (1..=3).contains(&rule.month)) &&
                    match rule.mode.as_str() {
                        "day" => (1..=31).contains(&rule.day),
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
    fn matches(&self, d: NaiveDate) -> bool {
        let weekday = d.weekday().num_days_from_monday();
        match self.kind.as_str() {
            "daily"=>true,
            "weekly"=>weekday==self.weekday,
            "monthly"|"quarterly"=>{
                if self.kind=="quarterly" && d.month0()%3+1 != self.month {return false;}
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
        for offset in 0..=1500{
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
        self.db.execute_batch("CREATE TABLE IF NOT EXISTS task_recurrence(
            source_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
            rule TEXT NOT NULL, next_at INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS recurrence_next_at ON task_recurrence(next_at);
            CREATE TABLE IF NOT EXISTS recurrence_missed(id INTEGER PRIMARY KEY AUTOINCREMENT,
                source_id TEXT NOT NULL REFERENCES task_recurrence(source_id) ON DELETE CASCADE,
                fire_at INTEGER NOT NULL, title TEXT NOT NULL, UNIQUE(source_id,fire_at));
            CREATE TABLE IF NOT EXISTS todo_preferences(key TEXT PRIMARY KEY, value TEXT NOT NULL);").map_err(|e|e.to_string())
    }
    pub fn list_recurrence(&self)->Result<Vec<Value>>{
        self.rows("SELECT source_id,rule,next_at FROM task_recurrence",[])
    }
    pub fn font_size(&self)->Result<String>{
        Ok(self.rows("SELECT value FROM todo_preferences WHERE key='font_size'",[])?.first().and_then(|v|v["value"].as_str()).unwrap_or("normal").to_string())
    }
    pub fn font_size_set(&self,size:&str)->Result<()>{
        if !["x-small","small","normal","large","x-large"].contains(&size){return Err("글씨 크기를 선택해주세요.".into());}
        self.exec("INSERT INTO todo_preferences(key,value) VALUES('font_size',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[size])
    }
    pub fn recurrence_action(&self, action:&str, p:&Value)->Result<Value>{
        let source=string(p,"id")?;
        let task=self.task(source)?;
        if action=="recurrence:remove"{
            self.exec("DELETE FROM task_recurrence WHERE source_id=?",[source])?;
            return Ok(Value::Null);
        }
        let rule=Rule::read(&p["rule"])?;
        let next=rule.next(&Local,now())?;
        let title=rule.title(&Local,next,string(&task,"title")?)?;
        if action=="recurrence:save"{
            self.exec("INSERT INTO task_recurrence(source_id,rule,next_at) VALUES(?,?,?)
                ON CONFLICT(source_id) DO UPDATE SET rule=excluded.rule,next_at=excluded.next_at",
                params![source,serde_json::to_string(&rule).map_err(|e|e.to_string())?,next])?;
        }
        Ok(json!({"nextAt":next,"title":title}))
    }
    pub fn missed_summary(&self)->Result<Value> {
        Ok(self.rows("SELECT count(*) AS count,coalesce(max(id),0) AS through FROM recurrence_missed",[])?.remove(0))
    }
    pub fn missed_list(&self,through:i64)->Result<Vec<Value>> {
        self.rows("SELECT id,fire_at,title FROM recurrence_missed WHERE id<=? ORDER BY fire_at,id",[through])
    }
    fn spawn_card(&self,row:&Value,title:&str)->Result<()> {
        let done=row["section"]=="done";
        let note=if done {row["restore_note_id"].as_str().unwrap_or(string(row,"note_id")?)}else{string(row,"note_id")?};
        let section=if done {row["restore_section"].as_str().unwrap_or("todo")}else{string(row,"section")?};
        self.add(note,title,Some(section))?;
        Ok(())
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
                for row in self.rows("SELECT m.id,m.title,t.note_id,t.section,t.restore_note_id,t.restore_section
                    FROM recurrence_missed m JOIN tasks t ON t.id=m.source_id WHERE m.id<=? ORDER BY m.fire_at,m.id",[through])?{
                    if kind=="all" || row["id"].as_i64().is_some_and(|id|selected.contains(&id)){
                        self.spawn_card(&row,string(&row,"title")?)?;
                        created+=1;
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
            let due=self.rows("SELECT r.source_id,r.rule,r.next_at,t.title,t.note_id,t.section,t.restore_note_id,t.restore_section
                FROM task_recurrence r JOIN tasks t ON t.id=r.source_id WHERE r.next_at<=? ORDER BY r.next_at,r.source_id",[time])?;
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
                    self.exec("INSERT OR IGNORE INTO recurrence_missed(source_id,fire_at,title) VALUES(?,?,?)",params![source,missed_at,title])?;
                    missed_at=rule.next(tz,missed_at)?;
                    changed=true;
                }
                if at>cutoff{
                    let title=rule.title(tz,at,string(&row,"title")?)?;
                    self.spawn_card(&row,&title)?;
                    created+=1;
                    changed=true;
                }
                self.exec("UPDATE task_recurrence SET next_at=? WHERE source_id=?",params![next,source])?;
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
        ];
        for (value,next,title) in cases{
            let r=Rule::read(&value).unwrap();assert_eq!(r.next(&Utc,at("2026-12-14T08:00:00Z")).unwrap(),at(next));
            assert_eq!(r.title(&Utc,at(next),"점검").unwrap(),title);
        }
        assert!(Rule::read(&json!({"kind":"weekly","weekday":7,"time":"24:00"})).is_err());
    }
    #[test]
    fn startup_skips_all_missed_occurrences_and_live_tick_creates_only_once(){
        let dir=std::env::temp_dir().join(format!("baaq-recurrence-{}",uuid::Uuid::new_v4()));
        let w=Workspace::open(&dir).unwrap();
        let state=w.state().unwrap();
        let note=string(&state["notes"][0],"id").unwrap();
        let id=w.add(note,"주간보고",Some("todo")).unwrap();
        let seed=at("2026-12-07T09:00:00Z");
        w.exec("INSERT INTO task_recurrence VALUES(?,?,?)",params![id,json!({"kind":"weekly","weekday":0,"time":"09:00"}).to_string(),seed]).unwrap();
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
        assert!(next["due_at"].is_null());
        let resume=at("2026-12-28T09:00:03Z");
        assert_eq!(w.tick_recurrence(&Utc,Some(live),resume).unwrap().0,0);
        let summary=w.missed_summary().unwrap();
        assert_eq!(summary["count"],3);
        let through=summary["through"].as_i64().unwrap();
        let rows=w.missed_list(through).unwrap();
        let kept=&rows[1];
        assert_eq!(w.missed_resolve(&json!({"through":through,"kind":"selected","ids":[kept["id"]]})).unwrap(),1);
        assert_eq!(w.missed_summary().unwrap()["count"],0);
        assert_eq!(w.missed_resolve(&json!({"through":through,"kind":"all"})).unwrap(),0);
        w.font_size_set("x-large").unwrap();
        drop(w);
        let w=Workspace::open(&dir).unwrap();
        assert_eq!(w.font_size().unwrap(),"x-large");
        assert_eq!(w.list_recurrence().unwrap().len(),1);
        w.action("task:delete",&json!({"id":id})).unwrap();
        assert!(w.list_recurrence().unwrap().is_empty());
        drop(w);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
