const LABELS = { 1440: '하루 전', 240: '4시간 전', 60: '1시간 전', 0: '예정 시간 도래' };

// Send one task per tick. Older thresholds for the same task are collapsed after
// sleep/restart. Delivery receipts live in SQLite, not in a transient timer.
function dispatchNextReminder(workspace, send, now = Date.now()) {
  const pending = workspace.dueReminders(now);
  if (!pending.length) return false;
  const sameTask = pending.filter(row => row.task_id === pending[0].task_id);
  const latest = sameTask[sameTask.length - 1];
  const delayed = now - latest.fire_at > 60000;
  const time = new Date(latest.due_at).toLocaleString('ko-KR', {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
  send({ title: `BAAQ-TODO · ${delayed ? '놓친 알림' : LABELS[latest.offset_minutes]}`,
    content: `${latest.title.slice(0,140)}\n예정: ${time}${delayed ? ` · ${LABELS[latest.offset_minutes]}` : ''}`,
    taskId: latest.task_id, noteId: latest.note_id });
  workspace.acknowledgeReminders(sameTask, latest.id, now);
  return true;
}
module.exports = { dispatchNextReminder };
