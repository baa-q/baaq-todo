const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const at=(...parts)=>path.join(root,...parts);
const read=(...parts)=>fs.readFileSync(at(...parts),'utf8');
const version=JSON.parse(read('package.json')).version;
const manifest=JSON.parse(read('docs','releases.json'));
const base='https://github.com/baa-q/baaq-todo/releases';
const releaseLink=v=>base+'/tag/v'+v;
const download=(v,kind)=>base+'/download/v'+v+'/BAAQ-TODO-'+v+'-'+kind+'.exe';
const mb=n=>(n/1048576).toFixed(1);
const esc=s=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const parts=v=>v.split('.').map(Number);
const compare=(a,b)=>{const x=parts(a),y=parts(b);return x[0]-y[0]||x[1]-y[1]||x[2]-y[2];};
function fail(message){throw new Error(message);}
const seen=new Set();
for(const [i,n] of manifest.entries()){
 if(!/^\d+\.\d+\.\d+$/.test(n.version)||seen.has(n.version)||i&&compare(manifest[i-1].version,n.version)<=0)fail('버전 이력을 최신순으로 입력하세요.');
 seen.add(n.version);
 if(!/^\d{4}-\d{2}-\d{2}$/.test(n.date)||!n.title?.trim()||!Array.isArray(n.highlights)||!n.highlights.length||!n.highlights.every(t=>typeof t==='string'&&t.trim()))fail('v'+n.version+'의 날짜·제목·변경 내용을 입력하세요.');
}
const latest=manifest[0];
if(!latest?.public||latest.version!==version||JSON.parse(read('src-tauri','tauri.conf.json')).version!==version||!read('src-tauri','Cargo.toml').includes('version = "'+version+'"'))fail('최신 공개 릴리즈 노트와 앱 버전을 맞춰주세요.');
if(process.argv.includes('--from-build')){
 for(const [field,kind] of [['portableBytes','Portable'],['setupBytes','Setup']]){
  latest[field]=fs.statSync(at('release','BAAQ-TODO-'+version+'-'+kind+'.exe')).size;
 }
 fs.writeFileSync(at('docs','releases.json'),JSON.stringify(manifest,null,2)+'\n');
}
if(!latest.portableBytes||!latest.setupBytes)fail('빌드 후 --from-build로 파일 크기를 반영하세요.');
if(process.argv.includes('--note')){
 const note=manifest.find(x=>x.version===(process.argv[process.argv.indexOf('--note')+1]||version));
 if(!note?.public)fail('공개 릴리즈 노트를 찾을 수 없습니다.');
 const prior=manifest[manifest.indexOf(note)+1];
 const intro=['## '+note.title,'',...note.highlights.map(x=>'- '+x)];
 const additional=prior&&!prior.public?prior.highlights.filter(x=>!note.highlights.includes(x)):[];
 if(additional.length){intro.push('','### 함께 포함된 v'+prior.version+' 변경 사항','',...additional.map(x=>'- '+x));}
 console.log([...intro,'','[사용 안내 및 버전 이력](https://baa-q.github.io/baaq-todo/#releases)'].join('\n'));process.exit(0);
}
const history=manifest.map((n,i)=>[
 '<article class="change-entry" id="v'+esc(n.version)+'">',
 '<div class="change-meta"><strong>v'+esc(n.version)+'</strong><time datetime="'+esc(n.date)+'">'+esc(n.date.replace(/-/g,'.'))+'</time>'+(!i?'<span>최신</span>':!n.public?'<span>내부 빌드</span>':'')+'</div>',
 '<div><h3>'+esc(n.title)+'</h3><ul>'+n.highlights.map(t=>'<li>'+esc(t)+'</li>').join('')+'</ul>'+(n.public?'<a class="change-link" href="'+releaseLink(n.version)+'">GitHub 릴리즈 보기</a>':'')+'</div>',
 '</article>'
].join('\n')).join('\n');
const fields={version:'v'+version,portableSize:mb(latest.portableBytes),setupSize:mb(latest.setupBytes),releaseUrl:releaseLink(version),portableUrl:download(version,'Portable'),setupUrl:download(version,'Setup'),history};
const original=read('docs','index.html');
let page=original;
for(const [key,value] of Object.entries(fields).filter(([key])=>!key.endsWith('Url'))){
 const pattern=new RegExp('(<!-- release:'+key+' -->)[\\s\\S]*?(<!-- /release:'+key+' -->)','g');
 if(!pattern.test(page))fail('안내 페이지에 '+key+' 위치가 없습니다.');
 page=page.replace(pattern,(_,a,b)=>a+value+b);
}
// URLs in attributes use stable delimiters because comments don't belong in attributes.
for(const [key,kind] of [['portableUrl','Portable'],['setupUrl','Setup'],['releaseUrl',null]]){
 const pattern=new RegExp('(data-release-link="'+key+'" href=")[^"]+(")','g');
 if(!pattern.test(page))fail('안내 페이지에 '+key+' 링크가 없습니다.');
 page=page.replace(pattern,(_,a,b)=>a+(kind?download(version,kind):releaseLink(version))+b);
}
if(process.argv.includes('--check')){
 if(page!==original)fail('안내 페이지가 최신이 아닙니다. npm run release:notes를 실행하세요.');
 console.log('PASS: v'+version+' app metadata and release guide match');
}else{fs.writeFileSync(at('docs','index.html'),page);console.log('Updated guide and release history for v'+version);}
