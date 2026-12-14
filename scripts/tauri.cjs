const path=require('node:path');
const fs=require('node:fs');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),local=path.join(root,'.tools/tauri');
const env={...process.env};
if(fs.existsSync(path.join(local,'cargo/bin/cargo.exe'))){env.CARGO_HOME=path.join(local,'cargo');env.RUSTUP_HOME=path.join(local,'rustup');env.PATH=path.join(local,'cargo/bin')+path.delimiter+path.dirname(process.execPath)+path.delimiter+env.PATH;}
function run(args){const r=spawnSync(process.execPath,args,{cwd:root,env,stdio:'inherit'});if(r.error)throw r.error;if(r.status!==0)process.exit(r.status??1);}
const command=process.argv[2]||'build';
if(command==='build')run([path.join(root,'node_modules/vite/bin/vite.js'),'build']);
run([path.join(root,'node_modules/@tauri-apps/cli/tauri.js'),command,...process.argv.slice(3)]);
if(command==='build'){
  const pkg=JSON.parse(fs.readFileSync(path.join(root,'src-tauri/tauri.conf.json'),'utf8'));
  fs.mkdirSync(path.join(root,'release'),{recursive:true});
  fs.copyFileSync(path.join(root,'src-tauri/target/release/baaq-todo.exe'),path.join(root,`release/BAAQ-TODO-${pkg.version}-Portable.exe`));
  const dir=path.join(root,'src-tauri/target/release/bundle/nsis');
  const installer=path.join(dir,`${pkg.productName}_${pkg.version}_x64-setup.exe`);
  if(!fs.existsSync(installer))throw Error(`Current-version installer was not generated: ${installer}`);
  fs.copyFileSync(installer,path.join(root,`release/BAAQ-TODO-${pkg.version}-Setup.exe`));
  run([path.join(root,'scripts/release-notes.cjs'),'--from-build']);
}
