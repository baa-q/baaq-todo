const tauri=window.__TAURI__;
if(tauri){
  window.sticky={
    call:(action,payload={})=>tauri.core.invoke('sticky_call',{action,payload}),
    onChange:callback=>{const pending=tauri.event.listen('sticky:changed',callback);return ()=>pending.then(unlisten=>unlisten());}
  };
  document.addEventListener('mousedown',event=>{
    if(event.button===0&&event.target.closest('.bar')&&!event.target.closest('button,input,select'))tauri.window.getCurrentWindow().startDragging();
  });
}
export async function confirmDelete(message='이 업무를 삭제할까요?'){
  if(!tauri)return window.confirm(message);
  const result=await window.sticky.call('dialog:confirm',{message});
  return result.ok&&result.value;
}
