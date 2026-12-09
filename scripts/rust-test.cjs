const path=require('node:path'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),local=path.join(root,'.tools/tauri');
const fixture=spawnSync(process.execPath,[path.join(__dirname,'compat-fixture.cjs')],{cwd:root,encoding:'utf8'});
if(fixture.status!==0)throw Error(fixture.stderr);
const env={...process.env,BAAQ_COMPAT_FIXTURE:fixture.stdout.trim()};
const fs=require('node:fs');let cargo='cargo';
if(fs.existsSync(path.join(local,'cargo/bin/cargo.exe'))){env.CARGO_HOME=path.join(local,'cargo');env.RUSTUP_HOME=path.join(local,'rustup');cargo=path.join(local,'cargo/bin/cargo.exe');}
const result=spawnSync(cargo,['test','--release','--manifest-path',path.join(root,'src-tauri/Cargo.toml')],{cwd:root,env,stdio:'inherit'});
if(result.error)throw result.error;process.exit(result.status??1);
