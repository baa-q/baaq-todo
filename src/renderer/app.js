import './style.css';
import { confirmDelete } from './platform.js';
import './reminders.css';
import './context-menu.css';
import { openContextMenu, closeContextMenu } from './context-menu.js';
const api = window.sticky;
const query = new URLSearchParams(location.search);
const noteId = query.get('note');
const historyMode = query.get('view') === 'history';
const root = document.querySelector('#app');
const sections = { today: [['todo','할 일'],['doing','작업중'],['done','완료']], backlog: [['soon','조만간'],['later','한동안']] };
let state, editing = false, paletteOpen = false, filterDate = '', search = '', refreshVersion = 0;
const icons = {
  bell:'<path d="M6 8a6 6 0 0 1 12 0c0 7 3 7 3 9H3c0-2 3-2 3-9ZM10 21h4"/>',
  pin:'<path d="m9 3 6 0-1 6 3 3H7l3-3-1-6ZM12 12v8"/>',
  palette:'<circle cx="12" cy="12" r="8"/><circle cx="9" cy="8" r=".6"/><circle cx="15" cy="8" r=".6"/><circle cx="7" cy="13" r=".6"/><path d="M17 14h-4v5"/>',
  history:'<path d="M4 10a8 8 0 1 1 1 7M4 4v6h6M12 7v5l3 2"/>',
  folder:'<path d="M3 6h7l2 2h9v12H3Z"/>',
  close:'<path d="m6 6 12 12M6 18 18 6"/>',
  trash:'<path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7"/>'
};
function el(tag, cls, text) { const n=document.createElement(tag); if(cls)n.className=cls; if(text!==undefined)n.textContent=text; return n; }
function button(label, action, icon) { const b=el('button',icon?'icon':'',icon?undefined:label); b.type='button';b.title=label;b.setAttribute('aria-label',label);if(icon)b.innerHTML=`<svg viewBox="0 0 24 24" aria-hidden="true">${icons[icon]}</svg>`;b.addEventListener('click',action);return b; }
let toastTimer;
function toast(message) {const n=document.querySelector('#toast');n.textContent=message;n.style.display='block';clearTimeout(toastTimer);toastTimer=setTimeout(()=>n.style.display='none',4500);}
async function call(action,payload={}) {try{const result=await api.call(action,payload);if(!result.ok)throw new Error(result.error);return result.value;}catch(e){toast(e.message);throw e;}}
function run(action,payload) {return call(action,payload).catch(()=>{});}
async function copyTasks(tasks) {
  try {const count=await call('tasks:copy',{ids:tasks.map(task=>task.id)});toast(`업무 제목 ${count}개를 복사했습니다.`);} catch {}
}
function copyButton(label,tasks) {
  const b=button(label,()=>copyTasks(tasks));b.classList.add('copy-list');b.disabled=!tasks.length;return b;
}
function localDay(value) {const d=new Date(value);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;}
function reminderDialog(task) {
  if(editing)return;editing=true;
  const dialog=el('dialog','reminder-dialog'),form=el('form');
  form.append(el('h2','','업무 알림'),el('p','reminder-task',task.title));
  const fields=el('div','reminder-datetime'),dateLabel=el('label','','날짜'),timeLabel=el('label','','시간');
  const date=el('input'),time=el('input');date.type='date';time.type='time';date.required=true;time.required=true;date.setAttribute('aria-label','알림 날짜');time.setAttribute('aria-label','알림 시간');
  if(task.due_at){const d=new Date(task.due_at);date.value=localDay(d);time.value=`${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;}
  dateLabel.append(date);timeLabel.append(time);fields.append(dateLabel,timeLabel);form.append(fields);
  const options=el('fieldset','reminder-options');options.append(el('legend','','언제 알려드릴까요?'));
  const selected=task.due_at?JSON.parse(task.reminder_offsets):[1440,240,60,0];
  for(const [offset,label] of [[1440,'하루 전'],[240,'4시간 전'],[60,'1시간 전'],[0,'도래 시']]){
    const item=el('label'),check=el('input');check.type='checkbox';check.value=String(offset);check.checked=selected.includes(offset);item.append(check,document.createTextNode(label));options.append(item);
  }
  form.append(options,el('p','reminder-help','PC의 현재 시간대를 기준으로 알립니다. 이미 지난 사전 알림은 건너뜁니다.'));
  form.append(el('p','reminder-help','앱을 트레이에 켜두면 알림을 받습니다. 완전히 종료하거나 PC가 꺼져 있는 동안에는 알림이 표시되지 않습니다.'));
  const error=el('p','reminder-error');error.setAttribute('role','alert');form.append(error);
  const controls=el('div','reminder-controls');const test=button('알림 테스트',async()=>{try{await call('notification:test');error.textContent='Windows에 테스트 알림을 요청했습니다. 보이지 않으면 Windows 알림·방해 금지 설정을 확인해주세요.';}catch(e){error.textContent=e.message;}});
  const remove=button('알림 해제',async()=>{try{await call('task:reminder',{id:task.id,dueAt:null,offsets:[]});dialog.close();}catch(e){error.textContent=e.message;}});remove.disabled=!task.due_at;
  const cancel=button('취소',()=>dialog.close()),save=el('button','primary','저장');save.type='submit';controls.append(test,remove,cancel,save);form.append(controls);
  form.onsubmit=async e=>{e.preventDefault();error.textContent='';
    const offsets=[...options.querySelectorAll('input:checked')].map(n=>Number(n.value));
    const due=new Date(`${date.value}T${time.value}:00`);
    if(!Number.isFinite(due.getTime())){error.textContent='날짜와 시간을 입력해주세요.';return;}
    if(!offsets.length){error.textContent='알림 시점을 하나 이상 선택해주세요.';return;}
    save.disabled=true;
    try{await call('task:reminder',{id:task.id,dueAt:due.toISOString(),offsets});dialog.close();}catch(e){error.textContent=e.message;}finally{save.disabled=false;}
  };
  dialog.append(form);document.body.append(dialog);
  dialog.addEventListener('close',()=>{dialog.remove();editing=false;refresh().catch(()=>{});},{once:true});
  dialog.showModal();date.focus();
}
function editTask(task,row) {
  if(editing)return;editing=true;
  const form=el('form','editor'),input=el('input');input.value=task.title;input.maxLength=1000;input.setAttribute('aria-label','업무 수정');
  const save=el('button','editor-save','저장');save.type='submit';const cancel=button('취소',()=>{editing=false;render();});cancel.className='editor-cancel';
  const controls=el('div','editor-controls'),hint=el('span','editor-hint','Enter 저장 · Esc 취소'),actions=el('div','editor-actions');
  actions.append(cancel,save);controls.append(hint,actions);form.append(input,controls);row.draggable=false;row.classList.add('is-editing');row.replaceChildren(form);input.focus();input.select();
  form.onsubmit=async e=>{e.preventDefault();if(save.disabled)return;save.disabled=true;cancel.disabled=true;try{await call('task:edit',{id:task.id,title:input.value});editing=false;await refresh();}catch{input.focus();}finally{save.disabled=false;cancel.disabled=false;}};
  input.onkeydown=e=>{if(e.key==='Escape'){editing=false;render();}};
}
function taskRow(task, inHistory=false) {
  const row=el('div',`task${task.completed_at?' done':''}`);row.dataset.id=task.id;
  row.tabIndex=0;
  const showMenu=e=>{
    if(editing||e.target.closest('input,select,textarea'))return;
    e.stopPropagation();
    const items=[
      {label:task.completed_at?'알림 설정 (완료 취소 후)':'알림 설정',disabled:Boolean(task.completed_at),action:()=>reminderDialog(task)},
      {label:'업무 수정',action:()=>editTask(task,row)},
      {label:'제목 복사',action:()=>copyTasks([task])},
      {label:task.completed_at?'완료 취소':'완료',action:()=>run('task:complete',{id:task.id,done:!task.completed_at})},
      {separator:true}
    ];
    state.notes.forEach(n=>sections[n.kind].forEach(([key,label])=>{
      if(n.id!==task.note_id||key!==task.section)items.push({label:`이동: ${n.title} / ${label}`,action:()=>run('task:move',{id:task.id,noteId:n.id,section:key})});
    }));
    items.push({separator:true},{label:'업무 삭제',danger:true,action:async()=>{if(await confirmDelete())run('task:delete',{id:task.id});}});
    openContextMenu(e,items,row);
  };
  row.addEventListener('contextmenu',showMenu);
  row.addEventListener('keydown',e=>{if((e.key==='F10'&&e.shiftKey)||e.key==='ContextMenu')showMenu(e);});
  const check=button(task.completed_at?'완료 취소':'완료',()=>run('task:complete',{id:task.id,done:!task.completed_at}));check.className='check';check.textContent=task.completed_at?'✓':'';
  const label=el('div','label');label.append(el('span','task-title',task.title));label.ondblclick=e=>{if(!e.target.closest('button'))editTask(task,row);};
  if(task.due_at){
    const badge=el('div',`due-badge${!task.completed_at&&Date.parse(task.due_at)<Date.now()?' overdue':''}`,`◷ ${new Date(task.due_at).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})}${task.completed_at?' · 알림 중지':''}`);
    label.append(badge);
  }
  const actions=el('div','task-actions');
  if(!task.completed_at){const alarm=button('알림 설정',()=>reminderDialog(task));alarm.classList.add('reminder-action');if(task.due_at)alarm.classList.add('active');actions.append(alarm);}
  actions.append(button('수정',()=>editTask(task,row)),button('삭제',async()=>{if(await confirmDelete())run('task:delete',{id:task.id});}));
  row.append(check,label);
  row.append(actions);
  if(inHistory){const source=el('div','source',`${state.notes.find(n=>n.id===task.note_id)?.title??''} · ${new Date(task.completed_at).toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'})}`);label.append(source);}
  if(!inHistory){
    row.draggable=true;
    row.addEventListener('dragstart',e=>{e.dataTransfer.setData('application/x-sticky-task',JSON.stringify({id:task.id,folder:state.folder}));e.dataTransfer.setData('text/plain',task.title);e.dataTransfer.effectAllowed='move';row.classList.add('dragging');});
    row.addEventListener('dragend',()=>{row.classList.remove('dragging');document.querySelectorAll('.drop-before,.drop-active').forEach(n=>n.classList.remove('drop-before','drop-active'));});
    const move=el('select','move-select');move.setAttribute('aria-label','항목 이동');move.append(new Option('이동…',''));
    state.notes.forEach(n=>sections[n.kind].forEach(([key,label])=>{if(n.id!==task.note_id||key!==task.section)move.append(new Option(`${n.title} / ${label}`,`${n.id}:${key}`));}));move.onchange=()=>{if(move.value){const [destination,section]=move.value.split(':');run('task:move',{id:task.id,noteId:destination,section});}};actions.prepend(move);
  }
  return row;
}
function setupDrop(list, section) {
  list.addEventListener('dragover',e=>{if(!e.dataTransfer.types.includes('application/x-sticky-task'))return;e.preventDefault();e.dataTransfer.dropEffect='move';list.classList.add('drop-active');list.querySelectorAll('.drop-before').forEach(n=>n.classList.remove('drop-before'));const row=e.target.closest('.task');if(row)row.classList.add('drop-before');});
  list.addEventListener('dragleave',e=>{if(!list.contains(e.relatedTarget))list.classList.remove('drop-active');});
  list.addEventListener('drop',e=>{e.preventDefault();list.classList.remove('drop-active');try{const payload=JSON.parse(e.dataTransfer.getData('application/x-sticky-task'));if(payload.folder!==state.folder)throw new Error('같은 워크스페이스 안에서만 이동할 수 있습니다.');run('task:move',{id:payload.id,noteId,section,beforeId:e.target.closest('.task')?.dataset.id??null});}catch(error){toast(error.message);}});
}
function sectionView(key, label, tasks) {
  const block=el('section','task-section');block.dataset.section=key;
  const visible=tasks.filter(t=>t.section===key&&(key!=='done'||localDay(t.completed_at)===localDay(new Date())));
  const heading=el('div','section-label');heading.append(el('span','',label),el('span','section-count',String(visible.length).padStart(2,'0')),copyButton(`${label} 목록 복사`,visible));block.append(heading);
  const list=el('div','list');list.dataset.section=key;list.setAttribute('aria-label',`${label} 목록`);visible.forEach(t=>list.append(taskRow(t)));
  if(!visible.length)list.append(el('div','empty',key==='done'?'오늘 완료한 업무가 모입니다.':'업무를 여기에 놓아 이동하세요.'));
  setupDrop(list,key);block.append(list);
  if(key!=='done'){
    const add=el('form','add-form'),submit=el('button','','+'),input=el('input');submit.type='submit';submit.setAttribute('aria-label',`${label} 업무 추가`);
    input.id=`new-task-${key}`;input.placeholder=`${label} 추가하고 Enter`;input.maxLength=1000;input.autocomplete='off';input.setAttribute('aria-label',`${label} 새 업무`);add.append(submit,input);
    add.onsubmit=async e=>{e.preventDefault();if(!input.value.trim()||submit.disabled)return;submit.disabled=true;try{await call('task:add',{noteId,title:input.value,section:key});input.value='';const live=document.getElementById(input.id);if(live)live.value='';await refresh();document.getElementById(input.id)?.focus();}catch{}finally{submit.disabled=false;}};
    block.append(add);
  }
  return block;
}
function renderNote() {
  const note=state.notes.find(n=>n.id===noteId);if(!note)return;
  document.body.dataset.color=note.color;
  const tasks=state.tasks.filter(t=>t.note_id===noteId),pending=tasks.filter(t=>!t.completed_at),today=tasks.filter(t=>t.completed_at&&localDay(t.completed_at)===localDay(new Date()));
  const shell=el('main','shell');const bar=el('header','bar');bar.append(el('span','brand','BAAQ-TODO'));
  const tools=el('div','tools');const pin=button(note.pinned?'고정 해제':'항상 위에 표시',()=>run('note:update',{id:noteId,patch:{pinned:!note.pinned}}),'pin');pin.classList.toggle('active',Boolean(note.pinned));pin.setAttribute('aria-pressed',String(Boolean(note.pinned)));
  tools.append(pin,button('색상 변경',()=>{paletteOpen=!paletteOpen;render();},'palette'),button('포스트잇 숨기기',()=>run('window:hide'),'close'));bar.append(tools);shell.append(bar);
  if(paletteOpen){
    const palette=el('div','palette');palette.setAttribute('role','group');palette.setAttribute('aria-label','메모 색상');
    [['sage','#9ab58b','녹색'],['sand','#d6c18e','노란색'],['rose','#d8a8a1','분홍색'],['blue','#9cbccb','파란색'],['slate','#535e57','회색']].forEach(([color,hex,name])=>{
      const selected=note.color===color,b=button(name,()=>run('note:update',{id:noteId,patch:{color}}));
      b.className=`swatch${selected?' selected':''}`;b.textContent='';b.setAttribute('aria-pressed',String(selected));
      b.style.setProperty('--swatch',hex);b.style.setProperty('--swatch-ink',color==='slate'?'#ffffff':'#293b2b');
      const check=el('span','swatch-check',selected?'✓':'');check.setAttribute('aria-hidden','true');b.append(check);palette.append(b);
    });shell.append(palette);
  }
  const heading=el('section','heading');heading.append(el('div','eyebrow',new Date().toLocaleDateString('ko-KR',{month:'long',day:'numeric',weekday:'long'})));
  heading.append(el('h1','title',note.title));
  const subtitle=el('div','subtitle');subtitle.append(el('span','',`${pending.length}개의 할 일`),el('span','',today.length?`오늘 ${today.length}개 완료`:'하나씩, 가볍게.'));heading.append(subtitle);shell.append(heading);
  const content=el('section','content');sections[note.kind].forEach(([key,label])=>content.append(sectionView(key,label,tasks)));shell.append(content);
  const footer=el('footer');footer.append(button('완료 이력',()=>run('history')),button('워크스페이스',()=>run('workspace')));shell.append(footer);root.replaceChildren(shell);
}
function renderHistory() {
  document.body.dataset.color='sand';const main=el('main','history');main.append(el('div','eyebrow','YOUR DAILY PROGRESS'),el('h1','','차곡차곡, 해낸 일'),el('p','intro','완료한 업무를 돌아보고, 필요하면 다시 할 일로 되돌리세요.'));
  const controls=el('div','history-controls');const date=el('input');date.type='date';date.value=filterDate;date.setAttribute('aria-label','완료 날짜');date.onchange=()=>{filterDate=date.value;render();};const find=el('input');find.id='history-search';find.type='search';find.placeholder='완료한 업무 검색';find.value=search;find.setAttribute('aria-label','완료 업무 검색');find.oninput=()=>{search=find.value;render();};controls.append(date,find,button('전체',()=>{filterDate='';search='';render();}));main.append(controls);
  const tasks=state.tasks.filter(t=>t.completed_at&&(!filterDate||localDay(t.completed_at)===filterDate)&&t.title.toLocaleLowerCase().includes(search.toLocaleLowerCase())).sort((a,b)=>b.completed_at.localeCompare(a.completed_at));
  controls.append(copyButton('목록 복사',tasks));
  main.append(el('p','copy-help','업무 제목만 한 줄씩 복사합니다. 날짜·검색 조건을 적용하거나 날짜별 복사를 이용하세요.'));
  let day;for(const task of tasks){const current=localDay(task.completed_at);if(current!==day){day=current;const heading=el('div','date-label');heading.append(el('span','',`${day} · ${new Date(task.completed_at).toLocaleDateString('ko-KR',{weekday:'long'})}`),copyButton(`${day} 목록 복사`,tasks.filter(t=>localDay(t.completed_at)===current)));main.append(heading);}main.append(taskRow(task,true));}
  if(!tasks.length)main.append(el('div','empty','아직 완료한 업무가 없습니다.'));
  main.append(el('div','history-footer',`로컬에 자동 저장 중 · ${state.folder}`));root.replaceChildren(main);
}
function render() {
  if(!state||editing)return;
  closeContextMenu();
  const active=document.activeElement, id=active?.id, value=active?.value, start=active?.selectionStart, end=active?.selectionEnd;
  const scroll=document.querySelector('.content')?.scrollTop;
  historyMode?renderHistory():renderNote();
  if(id){const next=document.getElementById(id);if(next){next.value=value;next.focus();if(start!==null&&start!==undefined)try{next.setSelectionRange(start,end);}catch{}}}
  if(scroll!==undefined&&document.querySelector('.content'))document.querySelector('.content').scrollTop=scroll;
}
async function refresh(){const version=++refreshVersion;const next=await call('state');if(version!==refreshVersion)return;state=next;render();}
document.addEventListener('copy',e=>{
  if(e.target.closest('input,textarea,[contenteditable="true"]'))return;
  const selection=window.getSelection();if(!selection||selection.isCollapsed||!e.clipboardData)return;
  const titles=[...root.querySelectorAll('.task-title')].filter(node=>selection.containsNode(node,true));
  if(!titles.length)return;
  e.preventDefault();e.clipboardData.setData('text/plain',titles.map(node=>node.textContent).join('\r\n'));
});
root.addEventListener('contextmenu',e=>{
  if(editing||e.target.closest('.task,input,select,textarea'))return;
  const section=e.target.closest('.task-section')?.dataset.section;
  const input=document.getElementById(`new-task-${section}`)||root.querySelector('.add-form input');
  openContextMenu(e,[
    {label:'업무 추가',disabled:!input,action:()=>input?.focus()},
    {label:'완료 이력',action:()=>run('history')},
    {label:'알림 테스트',action:()=>run('notification:test')}
  ],root);
});
if(api){api.onChange(()=>refresh().catch(()=>{}));refresh().catch(()=>{});setInterval(()=>refresh().catch(()=>{}),60000);}else{root.append(el('div','empty','Electron 앱으로 실행해주세요. npm run dev 또는 npm start'));}
