const weekMs=7*24*60*60*1000;
export function taskAge(task, now=Date.now()){
  if(task.completed_at)return null;
  const created=Date.parse(task.created_at??'');
  if(!Number.isFinite(created)||!Number.isFinite(now))return null;
  const weeks=Math.floor((now-created)/weekMs);
  return weeks<1?null:{weeks,tone:weeks===1?'yellow':'red'};
}
