const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const COLORS = ['sage', 'sand', 'rose', 'blue', 'slate'];
function text(value, max = 1000) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new Error(`1~${max}자 이내로 입력해주세요.`);
  return value.trim();
}
class Workspace {
  constructor(folder) {
    fs.mkdirSync(folder, { recursive: true });
    this.folder = folder;
    this.db = new DatabaseSync(path.join(folder, 'workspace.db'));
    try {
      this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;
        CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY, title TEXT NOT NULL, color TEXT NOT NULL, x INTEGER, y INTEGER, width INTEGER NOT NULL DEFAULT 360, height INTEGER NOT NULL DEFAULT 480, pinned INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, title TEXT NOT NULL, position INTEGER NOT NULL, completed_at TEXT, created_at TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS tasks_note ON tasks(note_id, position);`);
      if (!this.db.prepare('SELECT count(*) AS n FROM notes').get().n) {
        this.addNote('오늘 할 일', 'sage'); this.addNote('할 일', 'slate');
      }
      this.migrateSections();
      this.migrateReminders();
    } catch (error) { this.db.close(); throw error; }
  }
  migrateReminders() {
    if (this.db.prepare('PRAGMA user_version').get().user_version >= 2) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec(`ALTER TABLE tasks ADD COLUMN due_at TEXT;
        ALTER TABLE tasks ADD COLUMN reminder_offsets TEXT NOT NULL DEFAULT '[]';
        CREATE TABLE task_reminders (
          id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
          offset_minutes INTEGER NOT NULL, fire_at INTEGER NOT NULL,
          handled_at INTEGER, outcome TEXT, UNIQUE(task_id, offset_minutes)
        );
        CREATE INDEX reminders_pending ON task_reminders(handled_at, fire_at);
        PRAGMA user_version=2; COMMIT;`);
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  setReminder(id, dueAt, offsets, now = Date.now()) {
    const task = this.task(id);
    if (dueAt === null) {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.prepare("UPDATE tasks SET due_at=NULL,reminder_offsets='[]' WHERE id=?").run(id);
        this.db.prepare('DELETE FROM task_reminders WHERE task_id=?').run(id);
        this.db.exec('COMMIT');
      } catch (error) { this.db.exec('ROLLBACK'); throw error; }
      return;
    }
    if (task.completed_at) throw new Error('완료를 취소한 뒤 알림을 설정해주세요.');
    if (!Array.isArray(offsets) || !offsets.length || offsets.length > 4 || offsets.some(n => ![1440,240,60,0].includes(n)) || new Set(offsets).size !== offsets.length) throw new Error('알림 시점을 하나 이상 선택해주세요.');
    const sorted = [...offsets].sort((a,b)=>b-a);
    const encoded = JSON.stringify(sorted);
    const due = typeof dueAt === 'string' ? Date.parse(dueAt) : NaN;
    if (!Number.isFinite(due) || new Date(due).toISOString() !== dueAt) throw new Error('올바른 날짜와 시간을 입력해주세요.');
    // Saving unchanged settings must never reset delivery receipts.
    if (task.due_at === dueAt && task.reminder_offsets === encoded) return;
    if (due <= now) throw new Error('현재보다 이후의 날짜와 시간을 선택해주세요.');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (task.due_at !== dueAt) this.db.prepare('DELETE FROM task_reminders WHERE task_id=?').run(id);
      else {
        for (const row of this.db.prepare('SELECT id,offset_minutes FROM task_reminders WHERE task_id=?').all(id)) {
          if (!sorted.includes(row.offset_minutes)) this.db.prepare('DELETE FROM task_reminders WHERE id=?').run(row.id);
        }
      }
      const insert = this.db.prepare('INSERT OR IGNORE INTO task_reminders(id,task_id,offset_minutes,fire_at,handled_at,outcome) VALUES(?,?,?,?,?,?)');
      for (const offset of sorted) {
        const fire = due - offset * 60000;
        insert.run(randomUUID(),id,offset,fire,fire < now ? now : null,fire < now ? 'skipped' : null);
      }
      this.db.prepare('UPDATE tasks SET due_at=?,reminder_offsets=? WHERE id=?').run(dueAt,encoded,id);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  dueReminders(now = Date.now()) {
    return this.db.prepare(`SELECT r.*,t.title,t.note_id,t.due_at FROM task_reminders r
      JOIN tasks t ON t.id=r.task_id WHERE r.handled_at IS NULL AND r.fire_at<=? AND t.completed_at IS NULL
      ORDER BY r.fire_at,r.id`).all(now);
  }
  acknowledgeReminders(rows, latestId, now = Date.now()) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const update = this.db.prepare('UPDATE task_reminders SET handled_at=?,outcome=? WHERE id=? AND handled_at IS NULL');
      for (const row of rows) update.run(now,row.id === latestId ? 'notified' : 'superseded',row.id);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  migrateSections() {
    if (this.db.prepare('PRAGMA user_version').get().user_version >= 1) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec("ALTER TABLE notes ADD COLUMN kind TEXT; ALTER TABLE tasks ADD COLUMN section TEXT; ALTER TABLE tasks ADD COLUMN restore_note_id TEXT; ALTER TABLE tasks ADD COLUMN restore_section TEXT;");
      let notes = this.state().notes;
      const today = notes.find(n => n.title === '오늘 할 일') || notes[0];
      let backlog = notes.find(n => n.id !== today.id && ['곧 할 일', '할 일'].includes(n.title)) || notes.find(n => n.id !== today.id);
      if (!backlog) { const id = this.addNote('할 일', 'slate'); backlog = this.note(id); }
      this.db.prepare("UPDATE notes SET title='오늘 할 일',kind='today' WHERE id=?").run(today.id);
      this.db.prepare("UPDATE notes SET title='할 일',kind='backlog' WHERE id=?").run(backlog.id);
      const update = this.db.prepare('UPDATE tasks SET note_id=?,section=?,restore_note_id=?,restore_section=? WHERE id=?');
      for (const task of this.state().tasks) {
        const destination = task.note_id === today.id ? today.id : backlog.id;
        const section = destination === today.id ? 'todo' : task.note_id === backlog.id && notes.find(n=>n.id===task.note_id)?.title !== '한동안 할 일' ? 'soon' : 'later';
        update.run(task.completed_at ? today.id : destination, task.completed_at ? 'done' : section, task.completed_at ? destination : null, task.completed_at ? section : null, task.id);
      }
      this.db.prepare('DELETE FROM notes WHERE id NOT IN (?,?)').run(today.id, backlog.id);
      this.db.exec('PRAGMA user_version=1; COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  validSection(noteId, section) {
    const kind = this.note(noteId).kind;
    const valid = kind === 'today' ? ['todo','doing','done'] : ['soon','later'];
    const value = section ?? valid[0];
    if (!valid.includes(value)) throw new Error('카드에 맞는 항목을 선택해주세요.');
    return value;
  }
  state() { return { folder: this.folder, notes: this.db.prepare('SELECT * FROM notes ORDER BY rowid').all(), tasks: this.db.prepare('SELECT * FROM tasks ORDER BY position, created_at').all() }; }
  note(id) { const n = this.db.prepare('SELECT * FROM notes WHERE id=?').get(id); if (!n) throw new Error('포스트잇을 찾을 수 없습니다.'); return n; }
  task(id) { const t = this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id); if (!t) throw new Error('업무를 찾을 수 없습니다.'); return t; }
  addNote(title = '새 포스트잇', color = 'sage') {
    if (this.db.prepare('PRAGMA user_version').get().user_version >= 1) throw new Error('두 개의 기본 카드를 사용합니다.');
    if (!COLORS.includes(color)) throw new Error('잘못된 색상입니다.');
    const id = randomUUID(); this.db.prepare('INSERT INTO notes(id,title,color) VALUES(?,?,?)').run(id, text(title, 80), color); return id;
  }
  updateNote(id, patch) {
    const n = this.note(id);
    const title = n.title;
    const color = patch.color ?? n.color; if (!COLORS.includes(color)) throw new Error('잘못된 색상입니다.');
    this.db.prepare('UPDATE notes SET title=?,color=?,pinned=? WHERE id=?').run(title, color, patch.pinned === undefined ? n.pinned : Number(Boolean(patch.pinned)), id);
  }
  bounds(id, b) {
    if (![b.x,b.y,b.width,b.height].every(Number.isInteger)) throw new Error('잘못된 창 위치입니다.');
    this.db.prepare('UPDATE notes SET x=?,y=?,width=?,height=? WHERE id=?').run(b.x,b.y,b.width,b.height,id);
  }
  deleteNote(id) {
    throw new Error('기본 카드는 삭제할 수 없습니다.');
  }
  addTask(noteId, title, section) {
    section = this.validSection(noteId, section); const id = randomUUID();
    const now = new Date().toISOString();
    this.db.prepare('INSERT INTO tasks(id,note_id,title,position,completed_at,created_at,section,restore_note_id,restore_section) VALUES(?,?,?,?,?,?,?,?,?)').run(id, noteId, text(title), this.db.prepare('SELECT coalesce(max(position),-1)+1 AS p FROM tasks WHERE note_id=? AND section=?').get(noteId,section).p, section === 'done' ? now : null, now, section, section === 'done' ? noteId : null, section === 'done' ? 'todo' : null); return id;
  }
  editTask(id, title) { this.task(id); this.db.prepare('UPDATE tasks SET title=? WHERE id=?').run(text(title), id); }
  completeTask(id, done) {
    const task = this.task(id);
    if (Boolean(task.completed_at) === Boolean(done)) return;
    if (done) this.moveTask(id, this.db.prepare("SELECT id FROM notes WHERE kind='today'").get().id, null, 'done');
    else this.moveTask(id, task.restore_note_id || task.note_id, null, task.restore_section || 'todo');
  }
  deleteTask(id) { this.task(id); this.db.prepare('DELETE FROM tasks WHERE id=?').run(id); }
  moveTask(id, noteId, beforeId = null, section) {
    const task = this.task(id); section = this.validSection(noteId, section);
    if (id === beforeId) return;
    const ids = this.db.prepare('SELECT id FROM tasks WHERE note_id=? AND section=? AND id<>? ORDER BY position,created_at').all(noteId,section,id).map(t=>t.id);
    const index = beforeId === null ? ids.length : ids.indexOf(beforeId);
    if (index < 0) throw new Error('이동 위치가 변경되었습니다. 다시 시도해주세요.');
    ids.splice(index,0,id);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const completed = section === 'done';
      this.db.prepare('UPDATE tasks SET note_id=?,section=?,completed_at=?,restore_note_id=?,restore_section=? WHERE id=?').run(noteId,section,completed ? task.completed_at || new Date().toISOString() : null,completed ? task.restore_note_id || task.note_id : null,completed ? task.restore_section || task.section : null,id);
      if (task.completed_at && !completed) {
        const now = Date.now();
        this.db.prepare("UPDATE task_reminders SET handled_at=?,outcome='skipped' WHERE task_id=? AND handled_at IS NULL AND fire_at<=?").run(now,id,now);
      }
      const s=this.db.prepare('UPDATE tasks SET position=? WHERE id=?'); ids.forEach((key,i)=>s.run(i,key)); this.db.exec('COMMIT');
    }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  close() { this.db.close(); }
}
module.exports = { Workspace };
