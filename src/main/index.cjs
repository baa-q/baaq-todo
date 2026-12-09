const { app, BrowserWindow, ipcMain, dialog, Tray, Menu, nativeImage, screen, powerMonitor, clipboard } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const appIcon = path.join(__dirname, '../../assets/baaq-todo.ico');
const { Workspace } = require('./database.cjs');
const { dispatchNextReminder } = require('./reminders.cjs');
let workspace, tray, history, quitting = false, switching = false;
let reminderTimer, nextNotificationAt = 0;
const windows = new Map();
const testFolder = process.env.STICKY_TEST_WORKSPACE;
if (testFolder) app.setPath('userData', path.join(testFolder, '.app'));
const configFile = () => path.join(app.getPath('userData'), 'settings.json');
function notify() { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('sticky:changed'); }
function showDesktopNotification(message) {
  if (!tray || tray.isDestroyed()) throw new Error('알림을 준비 중입니다. 잠시 후 다시 시도해주세요.');
  tray.displayBalloon({ title: message.title, content: message.content, iconType: 'info', noSound: false, respectQuietTime: true });
}
function checkReminders() {
  if (!workspace || !tray || switching || quitting || Date.now() < nextNotificationAt) return;
  try {
    if (dispatchNextReminder(workspace, showDesktopNotification)) nextNotificationAt = Date.now() + 12000;
  } catch (error) { console.error('Reminder delivery failed:',error); nextNotificationAt = Date.now() + 30000; }
}
function load(w, query) {
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', e => e.preventDefault());
  if (process.env.STICKY_DEV_URL) { const u = new URL(process.env.STICKY_DEV_URL); Object.entries(query).forEach(([k,v])=>u.searchParams.set(k,v)); w.loadURL(u.href); }
  else w.loadFile(path.join(__dirname, '../../dist/index.html'), { query });
}
function options() { return { preload: path.join(__dirname, '../preload/index.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true }; }
function safeBounds(note, index) {
  const primary = screen.getPrimaryDisplay().workArea;
  const columns = Math.max(1, Math.floor((primary.width - 64) / 380));
  const box = { x: note.x ?? primary.x + 32 + (index % columns) * 380, y: note.y ?? primary.y + 48 + Math.floor(index / columns) * 40, width: note.width, height: note.height };
  const area = screen.getDisplayMatching(box).workArea;
  box.width = Math.min(Math.max(300, box.width), area.width); box.height = Math.min(Math.max(320, box.height), area.height);
  box.x = Math.max(area.x, Math.min(box.x, area.x + area.width - box.width)); box.y = Math.max(area.y, Math.min(box.y, area.y + area.height - box.height));
  return box;
}
function openNote(note, index = windows.size) {
  const w = new BrowserWindow({ ...safeBounds(note,index), icon: appIcon, minWidth: 300, minHeight: 320, frame: false, show: false, backgroundColor: '#e4eddf', title: note.title, alwaysOnTop: Boolean(note.pinned), webPreferences: options() });
  windows.set(note.id, w);
  w.once('ready-to-show', () => w.show());
  const save = () => { if (workspace && !switching && !w.isDestroyed()) workspace.bounds(note.id,w.getBounds()); };
  w.on('moved', save); w.on('resized', save);
  w.on('close', e => { if (!quitting && !switching) { e.preventDefault(); save(); w.hide(); } });
  w.on('closed', () => windows.delete(note.id));
  load(w, { note: note.id }); return w;
}
function showAll() { for (const w of windows.values()) { if (w.isMinimized()) w.restore(); w.show(); } }
function openHistory() {
  if (history && !history.isDestroyed()) { history.show(); history.focus(); return; }
  history = new BrowserWindow({ width: 760, height: 680, icon: appIcon, minWidth: 500, minHeight: 400, autoHideMenuBar: true, title: '완료 이력 · BAAQ-TODO', backgroundColor: '#f6f5ef', webPreferences: options() });
  load(history,{ view: 'history' });
}
function activate(folder) {
  if (workspace && path.resolve(folder) === path.resolve(workspace.folder)) return;
  const next = new Workspace(folder);
  try {
    fs.mkdirSync(app.getPath('userData'), {recursive:true});
    fs.writeFileSync(configFile()+'.tmp',JSON.stringify({folder},null,2));
    fs.renameSync(configFile()+'.tmp',configFile());
  } catch(e) { next.close(); throw e; }
  switching = true;
  for (const w of [...windows.values()]) w.destroy();
  if (history && !history.isDestroyed()) history.destroy();
  workspace?.close(); workspace = next; switching = false;
  nextNotificationAt = 0;
  workspace.state().notes.forEach(openNote);
  if (tray) { tray.removeBalloon(); checkReminders(); }
}
async function chooseWorkspace(owner) {
  const result = await dialog.showOpenDialog(owner, { title:'워크스페이스 폴더 선택 · 빈 폴더를 선택하면 새로 만듭니다', properties:['openDirectory','createDirectory'] });
  if (!result.canceled) activate(result.filePaths[0]);
}
function createTray() {
  tray = new Tray(nativeImage.createFromPath(appIcon)); tray.setToolTip('BAAQ-TODO');
  tray.setContextMenu(Menu.buildFromTemplate([
    {label:'모든 포스트잇 보이기',click:showAll}, {label:'모든 포스트잇 숨기기',click:()=>windows.forEach(w=>w.hide())},
    {label:'완료 이력',click:openHistory}, {type:'separator'},
    {label:'알림 테스트',click:()=>showDesktopNotification({title:'BAAQ-TODO · 알림 테스트',content:'이렇게 업무 알림을 받습니다. 앱을 트레이에 켜두세요.'})},
    {label:'워크스페이스 열기 / 만들기',click:()=>chooseWorkspace().catch(e=>dialog.showErrorBox('워크스페이스 오류',e.message))},
    {label:'종료',click:()=>app.quit()}
  ])); tray.on('double-click',showAll); tray.on('balloon-click',showAll);
}
ipcMain.handle('sticky:call',async(event,action,p={})=>{
  const owner = BrowserWindow.fromWebContents(event.sender);
  if (!owner || !BrowserWindow.getAllWindows().includes(owner) || event.senderFrame !== event.sender.mainFrame) throw new Error('잘못된 요청입니다.');
  try {
    let result;
    switch(action) {
      case 'state': return {ok:true,value:workspace.state()};
      case 'tasks:copy': {
        if (!Array.isArray(p.ids) || !p.ids.length || p.ids.some(id => typeof id !== 'string')) throw new Error('복사할 업무를 선택해주세요.');
        const tasks = new Map(workspace.state().tasks.map(task => [task.id, task]));
        const titles = p.ids.map(id => { const task = tasks.get(id); if (!task) throw new Error('업무 목록이 변경되었습니다. 다시 복사해주세요.'); return task.title; });
        clipboard.writeText(titles.join('\r\n'));
        return {ok:true,value:titles.length};
      }
      case 'note:update': workspace.updateNote(p.id,p.patch); windows.get(p.id)?.setAlwaysOnTop(Boolean(workspace.note(p.id).pinned)); windows.get(p.id)?.setTitle(workspace.note(p.id).title);break;
      case 'task:add':result=workspace.addTask(p.noteId,p.title,p.section);break;
      case 'task:edit':workspace.editTask(p.id,p.title);break;
      case 'task:reminder':workspace.setReminder(p.id,p.dueAt,p.offsets);break;
      case 'notification:test':showDesktopNotification({title:'BAAQ-TODO · 알림 테스트',content:'이렇게 업무 알림을 받습니다. 앱을 트레이에 켜두세요.'});nextNotificationAt=Date.now()+12000;break;
      case 'task:complete':workspace.completeTask(p.id,Boolean(p.done));break;
      case 'task:delete':workspace.deleteTask(p.id);break;
      case 'task:move':workspace.moveTask(p.id,p.noteId,p.beforeId??null,p.section);break;
      case 'window:hide':owner.hide();break;
      case 'history':openHistory();break;
      case 'workspace':await chooseWorkspace(owner);break;
      default:throw new Error('지원하지 않는 작업입니다.');
    }
    notify();return {ok:true,value:result};
  }catch(e){return {ok:false,error:e.message};}
});
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance',showAll);
  app.whenReady().then(async()=>{
    Menu.setApplicationMenu(null);
    let folder=testFolder;
    if(!folder){try{folder=JSON.parse(fs.readFileSync(configFile(),'utf8')).folder;if(!fs.existsSync(path.join(folder,'workspace.db')))folder=null;}catch{}}
    if(!folder){ const r=await dialog.showOpenDialog({title:'BAAQ-TODO · 데이터를 보관할 폴더를 선택하세요',properties:['openDirectory','createDirectory']}); if(r.canceled){app.quit();return;} folder=r.filePaths[0]; }
    activate(folder);createTray();checkReminders();
    reminderTimer=setInterval(checkReminders,1000);
    powerMonitor.on('resume',()=>{nextNotificationAt=0;checkReminders();});
  }).catch(e=>{dialog.showErrorBox('BAAQ-TODO 시작 오류',e.message);app.quit();});
  app.on('before-quit',()=>{quitting=true;clearInterval(reminderTimer);});
  app.on('will-quit',()=>{workspace?.close();tray?.destroy();});
  app.on('window-all-closed',()=>{});
  app.on('activate',showAll);
}
