import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = name => readFileSync("public/js/" + name, "utf8");
const library = read("class-library.mjs");
const helpers = vm.createContext({});
vm.runInContext(library.slice(library.indexOf("function normalized"),library.indexOf("// Use a detached")).replace(/^export /gm,""),helpers);
const files = [
  {folderPath:"",fileName:"root"}, {folderPath:"力学/運動",fileName:"斜面Ａ"},
  {folderPath:"力学/運動/実験",fileName:"記録"}, {folderPath:"力学演習",fileName:"小テスト"},
];
assert.equal(helpers.folderContents(files, "", "").dirs.length,2);
assert.equal(helpers.folderContents(files, "", "").visible.length,4);
assert.equal(helpers.folderContents(files,"力学","").dirs[0][1],"力学/運動");
assert.equal(helpers.folderContents(files,"力学/運動","").visible[0].fileName,"斜面Ａ");
assert.equal(helpers.folderContents(files,"力学","演習").visible.length,0);
assert.equal(helpers.folderContents(files,"","斜面a").visible.length,1);

const a = {id:"a",auth_user_id:"user-a",class_id:"A",student_login_id:"01",display_name:"同名",active:true};
const b = {id:"b",auth_user_id:"user-b",class_id:"B",student_login_id:"02",display_name:"同名",active:true};
const classes = [a,b].map(({class_id:id})=>({id,class_code:"CLS"+id,name:id,archived:false}));
const user = s => ({id:s.auth_user_id,app_metadata:{role:"student"}});
const storage = new Map();
const localStorage = {getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)};
let linked=false, loginCount=0, disposed=0, loads=0;
function sdk(second) {
  const me=second?b:a;
  return {
    auth:{
      async signInWithPassword({email,password}){
        loginCount++;
        assert.equal(email,"cw.cls"+me.class_id.toLowerCase()+"."+me.student_login_id+"@students.class-whiteboard.local");
        return password==="invalid"?{error:true}:{data:{user:user(me)}};
      },
      async getSession(){return {data:{session:{user:user(me)}}};},
      async signOut({scope}){assert.equal(scope,"local");assert(second); disposed++;},
    },
    async rpc(name,params){
      assert.equal(name,"student_class_link");
      if(second){assert.equal(params.proof,a.auth_user_id);return {data:"one-time-proof"};}
      if(params.action==="leave"){linked=false;return {};}
      assert.equal(params.proof,"one-time-proof");linked=true;return {};
    },
    from(table){
      const rows=table==="classes"?classes:table==="students"?
        (linked?[a,b]:[me]).map(s=>({...s,classes:classes.find(c=>c.id===s.class_id)})):
        Array.from({length:205},(_,i)=>({id:String(i),owner_kind:"student",class_id:"B",student_id:"b",
          name:"保存済み"+i,folder_path:"単元/実験",snapshot_path:"students/b/legacy.json"}));
      return {
        data:rows, select(){return this;},order(){return this;},limit(){return this;},
        eq(key,v){this.data=this.data.filter(row=>key.split(".").reduce((o,k)=>o[k],row)===v);return this;},
        range(start,end){this.data=this.data.slice(start,end+1);return this;},
        maybeSingle(){assert(this.data.length<=1);return {data:this.data[0]};},
      };
    },
    storage:{from:()=>({download:async path=>{
      loads++;assert.equal(path,"students/b/legacy.json");
      return {data:new Blob([JSON.stringify({objects:[{kind:"text",text:"保存済み"}]})])};
    }})},
  };
}
const context = vm.createContext({
  window:{location:{pathname:"student.html"},CLASS_WHITEBOARD_CONFIG:{supabaseUrl:"https://example.invalid",supabaseAnonKey:"fixture"}},
  crypto, localStorage, Blob, console, deterministicSpreadDelay:()=>0,waitForRealtimeSpread:async()=>{},
  runWithRateLimitRetry:action=>action(),
  createClient:(url,key,{auth})=>{
    if(!auth.persistSession){assert(!auth.autoRefreshToken && !auth.detectSessionInUrl);}
    return sdk(!auth.persistSession);
  },
});
const source = read("supabase-api.js");
vm.runInContext(source.slice(source.indexOf("const config = window.")).replace(/^export /gm,"")+"\nglobalThis.api={authApi, boardApi};",context);
const {authApi,boardApi}=context.api;
await authApi.signInStudent({classCode:"clsa",studentLoginId:"01",password:"primary-fixture"});
assert.equal((await authApi.listStudentClasses()).length,1);
const link={classCode:"clsb",studentLoginId:"02",password:"second-fixture"};
await assert.rejects(authApi.linkStudentClass({...link,password:"invalid"}));
assert.equal((await authApi.listStudentClasses()).length,1);
await authApi.linkStudentClass(link);
assert.equal(disposed,1);
assert(!JSON.stringify([...storage]).includes("fixture"));
const count=loginCount;
assert.equal((await authApi.getStudentSession()).classCode,"CLSA");
const items=await authApi.listStudentClasses();
assert.equal(items.length,2);
assert.equal(items[1].studentLoginId,"02");
const scope={classCode:items[1].class_code,role:"student",studentId:items[1].studentId};
const boards=await boardApi.listLibrary(scope);
assert.equal(boards.length,205);
assert.equal(loads,0);
assert.equal((await boardApi.previewPage(boards[0])).objects[0].text,"保存済み");
assert.equal((await boardApi.loadBoard({...scope,fileId:"0"})).fileName,"保存済み0");
assert.equal(loginCount,count);
await assert.rejects(boardApi.loadBoard({...scope,classCode:"CLSA",fileId:"0"}));
await authApi.unlinkStudentClass();
await assert.rejects(boardApi.listLibrary(scope));
console.log("Class library passed: nested search, legacy sign-in, isolated account linking, roster, paged file listing, preview, load and unlink (local SDK fixture).");
