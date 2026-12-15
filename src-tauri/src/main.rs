#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod db;
mod recurrence;
#[cfg(test)] mod tests;
use db::{Result, Workspace, string};
use serde_json::{json, Value};
use std::{path::{Path, PathBuf}, sync::{Mutex, atomic::{AtomicBool, Ordering}}, time::Duration};
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_clipboard_manager::ClipboardExt;

struct Store { workspace: Mutex<Option<Workspace>>, switching: AtomicBool, next_alert: Mutex<i64> }
fn err(e:impl std::fmt::Display)->String{e.to_string()}
fn with_workspace<T>(app:&tauri::AppHandle,f:impl FnOnce(&Workspace)->Result<T>)->Result<T>{let state=app.state::<Store>();let guard=state.workspace.lock().map_err(err)?;f(guard.as_ref().ok_or("워크스페이스를 여는 중입니다.")?)}
fn config_path(app:&tauri::AppHandle)->Result<PathBuf>{
    if let Some(folder)=std::env::var_os("BAAQ_TEST_WORKSPACE"){return Ok(PathBuf::from(folder).join(".app/settings.json"))}
    Ok(app.path().app_config_dir().map_err(err)?.join("settings.json"))
}
fn show_all(app:&tauri::AppHandle){for (label,w) in app.webview_windows(){if label.starts_with("note-"){let _=w.unminimize();let _=w.show();let _=w.set_focus();}}}
fn problem(app:&tauri::AppHandle,message:impl ToString){app.dialog().message(message.to_string()).title("BAAQ-TODO").kind(tauri_plugin_dialog::MessageDialogKind::Error).show(|_|{});}
fn window_events(window:&tauri::WebviewWindow,note:Option<String>){
    let w=window.clone();window.on_window_event(move|event|{
        match event {
            tauri::WindowEvent::CloseRequested{api,..}=>{api.prevent_close();let _=w.hide();},
            tauri::WindowEvent::Moved(_)|tauri::WindowEvent::Resized(_)=>{
                if let Some(key)=&note{let app=w.app_handle();if app.state::<Store>().switching.load(Ordering::SeqCst){return;}
                    if let (Ok(position),Ok(size),Ok(scale))=(w.outer_position(),w.inner_size(),w.scale_factor()){
                        let size=size.to_logical::<u32>(scale);let position=position.to_logical::<i32>(scale);
                        let _=with_workspace(app,|db|db.bounds(key,position.x,position.y,size.width,size.height));
                    }
                }
            }, _=>{}
        }
    });
}
fn open_notes(app:&tauri::AppHandle)->Result<()> {
    let state=with_workspace(app,|db|db.state())?;
    for (index,note) in state["notes"].as_array().ok_or("잘못된 카드 데이터")?.iter().enumerate(){
        let key=string(note,"id")?;
        let mut x=note["x"].as_f64().unwrap_or(32.0+index as f64*380.0);
        let mut y=note["y"].as_f64().unwrap_or(48.0);
        let mut width=note["width"].as_f64().unwrap_or(360.0).max(300.0);
        let mut height=note["height"].as_f64().unwrap_or(480.0).max(320.0);
        let monitors=app.available_monitors().map_err(err)?;
        let selected=monitors.iter().find(|m|{let p=m.position().to_logical::<f64>(m.scale_factor());let s=m.size().to_logical::<f64>(m.scale_factor());x+width>p.x&&x<p.x+s.width&&y+height>p.y&&y<p.y+s.height}).or(monitors.first());
        if let Some(m)=selected {let area=m.work_area();let p=area.position.to_logical::<f64>(m.scale_factor());let s=area.size.to_logical::<f64>(m.scale_factor());width=width.min(s.width);height=height.min(s.height);x=x.max(p.x).min(p.x+s.width-width);y=y.max(p.y).min(p.y+s.height-height);}
        let window=WebviewWindowBuilder::new(app,format!("note-{key}"),WebviewUrl::App(format!("index.html?note={key}").into()))
            .title(string(note,"title")?).decorations(false).inner_size(width,height).min_inner_size(300.0,320.0).position(x,y)
            .always_on_top(note["pinned"].as_i64().unwrap_or(0)!=0).disable_drag_drop_handler()
            .on_navigation(|url|matches!(url.host_str(),Some("tauri.localhost")|Some("localhost"))||url.scheme()=="tauri")
            .build().map_err(err)?;
        window_events(&window,Some(key.into()));
    } Ok(())
}
fn recurring_settings(app:&tauri::AppHandle)->Result<()> {
    if let Some(w)=app.get_webview_window("recurring-settings"){w.show().map_err(err)?;w.set_focus().map_err(err)?;return Ok(())}
    let w=WebviewWindowBuilder::new(app,"recurring-settings",WebviewUrl::App("index.html?view=recurring".into()))
        .title("주기적인 · BAAQ-TODO").inner_size(430.0,460.0).min_inner_size(320.0,300.0).disable_drag_drop_handler()
        .on_navigation(|url|matches!(url.host_str(),Some("tauri.localhost")|Some("localhost"))||url.scheme()=="tauri")
        .build().map_err(err)?;
    window_events(&w,None);Ok(())
}
fn history(app:&tauri::AppHandle)->Result<()> {
    if let Some(w)=app.get_webview_window("history"){w.show().map_err(err)?;w.set_focus().map_err(err)?;return Ok(())}
    let w=WebviewWindowBuilder::new(app,"history",WebviewUrl::App("index.html?view=history".into()))
        .title("완료 이력 · BAAQ-TODO").inner_size(760.0,680.0).min_inner_size(500.0,400.0).disable_drag_drop_handler()
        .on_navigation(|url|matches!(url.host_str(),Some("tauri.localhost")|Some("localhost"))||url.scheme()=="tauri")
        .build().map_err(err)?;
    window_events(&w,None);Ok(())
}
fn activate(app:&tauri::AppHandle,folder:&Path)->Result<()> {
    let canonical=dunce::canonicalize(folder).map_err(err)?;
    if with_workspace(app,|db|Ok(db.folder==canonical)).unwrap_or(false){show_all(app);return Ok(())}
    let next=Workspace::open(&canonical)?;
    next.tick_recurrence(&chrono::Local,None,db::now())?;
    let config=config_path(app)?;std::fs::create_dir_all(config.parent().unwrap()).map_err(err)?;
    let tmp=config.with_extension("tmp");std::fs::write(&tmp,serde_json::to_vec(&json!({"folder":canonical})).map_err(err)?).map_err(err)?;
    // Windows rename replaces a file atomically through MoveFileEx in std.
    std::fs::rename(tmp,config).map_err(err)?;
    let state=app.state::<Store>();state.switching.store(true,Ordering::SeqCst);
    for w in app.webview_windows().values(){let _=w.destroy();}
    *state.workspace.lock().map_err(err)?=Some(next);
    *state.next_alert.lock().map_err(err)?=0;
    let result=open_notes(app);state.switching.store(false,Ordering::SeqCst);result
}
fn choose(app:&tauri::AppHandle)->Result<bool>{
    let folder=app.dialog().file().set_title("BAAQ-TODO · 기존 업무 폴더 또는 새 폴더를 선택하세요").blocking_pick_folder();
    if let Some(folder)=folder {activate(app,&folder.into_path().map_err(err)?)?;Ok(true)}else{Ok(false)}
}
fn notify(app:&tauri::AppHandle,title:&str,body:&str)->Result<()> {
    // Portable apps do not have an installer-created Start Menu identity.
    // Register the per-user notification name without requiring elevation.
    let (key,_)=winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
        .create_subkey("Software\\Classes\\AppUserModelId\\com.baaq.todo").map_err(err)?;
    key.set_value("DisplayName",&"BAAQ-TODO").map_err(err)?;
    let icon=app.path().app_config_dir().map_err(err)?.join("notification.ico");
    if !icon.exists(){std::fs::create_dir_all(icon.parent().unwrap()).map_err(err)?;std::fs::write(&icon,include_bytes!("../../assets/baaq-todo.ico")).map_err(err)?;}
    key.set_value("IconUri",&icon.to_string_lossy().as_ref()).map_err(err)?;
    // Wait for Windows to accept the toast before recording delivery, so a
    // failed send remains pending and can be retried on the next tick.
    let notification=notify_rust::Notification::new().app_id("com.baaq.todo").summary(title).body(body).show().map_err(err)?;
    let app=app.clone();
    std::thread::spawn(move||{let _=notification.wait_for_response(move |response:&notify_rust::NotificationResponse|{
        if response.is_default_action(){show_all(&app);}
    });});
    Ok(())
}
fn test_notification(app:&tauri::AppHandle)->Result<()> {notify(app,"BAAQ-TODO · 알림 테스트","이렇게 업무 알림을 받습니다. 앱을 트레이에 켜두세요.")?;*app.state::<Store>().next_alert.lock().map_err(err)?=db::now()+12000;Ok(())}
fn reminder_tick(app:&tauri::AppHandle)->Result<()> {
    let time=db::now();let state=app.state::<Store>();
    if state.switching.load(Ordering::SeqCst)||time<*state.next_alert.lock().map_err(err)?{return Ok(())}
    let sent=with_workspace(app,|db|{
        let pending=db.due(time)?;if pending.is_empty(){return Ok(false)}
        let rows=pending.iter().filter(|r|r["task_id"]==pending[0]["task_id"]).cloned().collect::<Vec<_>>();let latest=rows.last().unwrap();
        let label=match latest["offset_minutes"].as_i64().unwrap_or(0){1440=>"하루 전",240=>"4시간 전",60=>"1시간 전",_=>"예정 시간 도래"};
        let delayed=time-latest["fire_at"].as_i64().unwrap_or(time)>60000;
        let date=chrono::DateTime::parse_from_rfc3339(string(latest,"due_at")?).map_err(err)?.with_timezone(&chrono::Local).format("%m/%d %H:%M").to_string();
        let title=string(latest,"title")?.chars().take(140).collect::<String>();
        notify(app,&format!("BAAQ-TODO · {}",if delayed{"놓친 알림"}else{label}),&format!("{title}\n예정: {date}{}",if delayed{format!(" · {label}")}else{String::new()}))?;
        db.acknowledge(&rows,string(latest,"id")?,time)?;Ok(true)
    })?;
    if sent{*state.next_alert.lock().map_err(err)?=time+12000;}Ok(())
}
#[tauri::command]
async fn sticky_call(app:tauri::AppHandle,window:tauri::WebviewWindow,action:String,payload:Value)->Value {
    let result:Result<Value>=(||{
        let p=&payload;
        match action.as_str(){
            "window:hide"=>{window.hide().map_err(err)?;},
            "history"=>{history(&app)?;},
            "recurring:open"=>{recurring_settings(&app)?;},
            "workspace"=>{choose(&app)?;},
            "notification:test"=>test_notification(&app)?,
            "dialog:confirm"=>{return Ok(json!(app.dialog().message(string(p,"message")?).title("BAAQ-TODO").buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancelCustom("삭제".into(),"취소".into())).blocking_show()));},
            "tasks:copy"=>{
                let ids=p["ids"].as_array().filter(|v|!v.is_empty()).ok_or("복사할 업무를 선택해주세요.")?;
                let titles=with_workspace(&app,|db|ids.iter().map(|v|{let task=db.task(v.as_str().ok_or("잘못된 업무 ID")?)?;Ok(string(&task,"title")?.to_string())}).collect::<Result<Vec<_>>>())?;
                app.clipboard().write_text(titles.join("\r\n")).map_err(err)?;return Ok(json!(titles.len()));
            },
            "note:update"=>{with_workspace(&app,|db|db.action(&action,p))?;let n=with_workspace(&app,|db|db.note(string(p,"id")?))?;if let Some(w)=app.get_webview_window(&format!("note-{}",string(p,"id")?)){w.set_always_on_top(n["pinned"]==1).map_err(err)?;}},
            _=>{let result=with_workspace(&app,|db|db.action(&action,p))?;if action!="state" && action!="recurrence:preview" && action!="recurrence:preview-new" && action!="recurrence:missed-list"{let _=app.emit("sticky:changed",());}return Ok(result);}
        }
        let _=app.emit("sticky:changed",());Ok(Value::Null)
    })();
    match result{Ok(value)=>json!({"ok":true,"value":value}),Err(error)=>json!({"ok":false,"error":error})}
}
fn startup_folder(app:&tauri::AppHandle)->Option<PathBuf>{
    if let Some(folder)=std::env::var_os("BAAQ_TEST_WORKSPACE"){return Some(folder.into())}
    let mut candidates=vec![];
    if let Ok(path)=config_path(app){candidates.push(path);}
    if let Some(roaming)=std::env::var_os("APPDATA"){for name in ["Sticky TODO","baaq-sticky-todo","BAAQ-TODO"]{candidates.push(PathBuf::from(&roaming).join(name).join("settings.json"));}}
    candidates.into_iter().find_map(|p|{let content=std::fs::read(p).ok()?;let value:Value=serde_json::from_slice(&content).ok()?;let path=PathBuf::from(value["folder"].as_str()?);path.join("workspace.db").exists().then_some(path)})
}
fn main(){
    let builder=tauri::Builder::default();
    // An isolated test workspace must not attach to the user's already running instance.
    let builder=if std::env::var_os("BAAQ_TEST_WORKSPACE").is_some(){builder}
        else{builder.plugin(tauri_plugin_single_instance::init(|app,_,_|show_all(app)))};
    builder.plugin(tauri_plugin_dialog::init()).plugin(tauri_plugin_clipboard_manager::init())
        .manage(Store{workspace:Mutex::new(None),switching:AtomicBool::new(false),next_alert:Mutex::new(0)})
        .invoke_handler(tauri::generate_handler![sticky_call])
        .setup(|app|{
            use tauri::{menu::{Menu,MenuItem},tray::{TrayIconBuilder,TrayIconEvent}};
            let handle=app.handle();
            let items=[("show","모든 포스트잇 보이기"),("hide","모든 포스트잇 숨기기"),("history","완료 이력"),("recurring","주기적인"),("test","알림 테스트"),("workspace","워크스페이스 열기 / 만들기"),("quit","종료")].into_iter().map(|(id,label)|MenuItem::with_id(handle,id,label,true,None::<&str>)).collect::<std::result::Result<Vec<_>,_>>()?;
            let refs=items.iter().map(|i|i as &dyn tauri::menu::IsMenuItem<_>).collect::<Vec<_>>();let menu=Menu::with_items(handle,&refs)?;
            TrayIconBuilder::new().icon(app.default_window_icon().unwrap().clone()).tooltip("BAAQ-TODO").menu(&menu).show_menu_on_left_click(false)
                .on_tray_icon_event(|tray,event|{if matches!(event,TrayIconEvent::DoubleClick{..}){show_all(tray.app_handle());}})
                .on_menu_event(|app,event|{let app=app.clone();let id=event.id().as_ref().to_string();std::thread::spawn(move||{
                    let result=match id.as_str(){"show"=>{show_all(&app);Ok(())},"hide"=>{for (label,w) in app.webview_windows(){if label.starts_with("note-"){let _=w.hide();}}Ok(())},"history"=>history(&app),"recurring"=>recurring_settings(&app),"test"=>test_notification(&app),"workspace"=>choose(&app).map(|_|()),"quit"=>{app.exit(0);Ok(())},_=>Ok(())};if let Err(e)=result{problem(&app,e);}
                });}).build(app)?;
            let app=app.handle().clone();std::thread::spawn(move||{
                let result=if let Some(folder)=startup_folder(&app){activate(&app,&folder).map(|_|true)}else{choose(&app)};
                match result{Ok(true)=>{},Ok(false)=>{app.exit(0);return},Err(e)=>{problem(&app,e);}}
                let mut prev=Some(db::now());
                loop{std::thread::sleep(Duration::from_secs(1)); let time=db::now();
                    if !app.state::<Store>().switching.load(Ordering::SeqCst){
                        match with_workspace(&app,|database|database.tick_recurrence(&chrono::Local,prev,time)){
                            Ok((_,changed))=>{if changed{let _=app.emit("sticky:changed",());}}, Err(e)=>eprintln!("Recurrence: {e}"),
                        }
                    } prev=Some(time); if let Err(e)=reminder_tick(&app){eprintln!("Reminder: {e}");if let Ok(mut next)=app.state::<Store>().next_alert.lock(){*next=db::now()+30000;}}}
            });Ok(())
        })
        .build(tauri::generate_context!()).expect("BAAQ-TODO 시작 실패")
        .run(|_,event|{if let tauri::RunEvent::ExitRequested{code:None,api,..}=event{api.prevent_exit();}});
}
