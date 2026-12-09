const fs=require('node:fs'),path=require('node:path');
const {Workspace}=require('../src/main/database.cjs');
const folder=fs.mkdtempSync(path.resolve('.test-output','electron-compat-'));
const w=new Workspace(folder),[a,b]=w.state().notes;
const x=w.addTask(a.id,'주간보고 <자료> & 검토','doing');
const y=w.addTask(b.id,'개인정보영향평가 질의 대응','later');
w.setReminder(x,new Date(Date.now()+2*86400000).toISOString(),[1440,240,60,0]);w.completeTask(y,true);
w.updateNote(a.id,{color:'rose',pinned:true});w.bounds(a.id,{x:100,y:100,width:380,height:520});
fs.writeFileSync(path.join(folder,'expected.json'),JSON.stringify(w.state(),null,2));w.close();console.log(folder);
