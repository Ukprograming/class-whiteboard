import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { indexLibrary, visibleItems, topLevel, availableFolder, validName } from "../public/js/library-model.mjs";

const read = name => readFileSync("public/js/" + name, "utf8");
const files = [
  {folderPath:"",fileName:"root",fileId:"1"}, {folderPath:"力学/運動",fileName:"斜面Ａ",fileId:"2"},
  {folderPath:"力学/運動/実験",fileName:"記録",fileId:"3"}, {folderPath:"力学演習",fileName:"小テスト",fileId:"4"},
];
const index = indexLibrary({files});
const contents = (folder="",keyword="") => visibleItems(index,{folder,keyword});
assert.equal(contents().filter(item=>item.folderId).length,2);
assert.equal(contents().filter(item=>item.fileId).length,1);
assert.equal(contents("力学")[0].path,"力学/運動");
assert.equal(contents("力学/運動").find(i=>i.fileId).fileName,"斜面Ａ");
assert.equal(contents("力学","演習").length,0);
assert.equal(contents("","斜面a").length,1);
assert.equal(index.counts.get("力学"),2);
assert.equal(availableFolder(index,"力学/廃止/新規"),"力学");
assert.equal(topLevel(contents("","力学")).length,2);
assert(!validName("..") && !validName("a/b") && validName("第１章　運動"));
const empty = {folderId:"5",path:"未使用",name:"未使用",favorite:true};
const deleted = {folderId:"6",path:"未使用",name:"未使用",trashedAt:"2026-12-01",trashRoot:"6"};
const filtered = indexLibrary({folders:[empty,deleted],files:[
  {...files[0],pinned:true}, {...files[1],lastOpenedAt:"2026-12-12"},
  {...files[2],folderPath:"未使用",trashedAt:"2026-12-01",trashRoot:"6"}
]});
assert.deepEqual(visibleItems(filtered,{view:"trash"}),[deleted]);
assert.deepEqual(visibleItems(filtered,{view:"favorites"}),[empty]);
assert.equal(visibleItems(filtered,{view:"recent"})[0].fileId,"2");
assert.equal(visibleItems(filtered,{keyword:"未使用"})[0],empty);
assert.equal(filtered.counts.get("未使用") || 0,0);

const a = {id:"a",auth_user_id:"user-a",class_id:"A",student_login_id:"01",account_login_id:"01",display_name:"同名",active:true};
const b = {id:"b",auth_user_id:"user-b",class_id:"B",student_login_id:"02",account_login_id:"02.2",display_name:"同名",active:true};
const classes = [a,b].map(({class_id:id})=>({id,class_code:"CLS"+id,name:id,archived:false}));
const user = s => ({id:s.auth_user_id,app_metadata:{role:"student"}});
const storage = new Map();
const localStorage = {getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)};
let linked=false, loginCount=0, disposed=0, loads=0;
function sdk(second) {
  const me=second?b:a;
  return {
    auth:{
      async setSession({access_token,refresh_token}){
        loginCount++;
        assert.equal(access_token,me.auth_user_id);
        assert.equal(refresh_token,"fixture-refresh");
        return {data:{user:user(me),session:{user:user(me)}}};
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
        data:rows, select(){return this;},order(){return this;},limit(n){this.data=this.data.slice(0,n);return this;},
        is(key,v){this.data=this.data.filter(row=>(row[key]??null)===v);return this;},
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
  async fetch(url, request) {
    assert.equal(url,"https://example.invalid/functions/v1/student-login");
    const body = JSON.parse(request.body);
    const primary = body.studentLoginId === "01";
    if (primary) assert(!("classCode" in body));
    else assert.equal(body.classCode,"CLSB");
    if(body.password === "invalid") return Response.json({ok:false},{status:401});
    return Response.json({ok:true,access_token:(primary?a:b).auth_user_id,refresh_token:"fixture-refresh"});
  },
  runWithRateLimitRetry:action=>action(),
  createClient:(url,key,{auth})=>{
    if(!auth.persistSession){assert(!auth.autoRefreshToken && !auth.detectSessionInUrl);}
    return sdk(!auth.persistSession);
  },
});
const source = read("supabase-api.js");
vm.runInContext(source.slice(source.indexOf("const config = window.")).replace(/^export /gm,"")+"\nglobalThis.api={authApi, boardApi};",context);
const {authApi,boardApi}=context.api;
const hintsKey="classWhiteboard.studentLoginHints.v1";
storage.set(hintsKey,JSON.stringify([{classCode:"CLSB",studentLoginId:"02"}]));
await authApi.signInStudent({studentLoginId:"01",password:"primary-fixture"});
assert.equal((await authApi.listStudentClasses()).length,1);
const link={classCode:"clsb",studentLoginId:"02",password:"second-fixture"};
await assert.rejects(authApi.linkStudentClass({...link,password:"invalid"}));
assert.equal((await authApi.listStudentClasses()).length,1);
await authApi.linkStudentClass(link);
assert.deepEqual(JSON.parse(storage.get(hintsKey)).map(h=>h.studentLoginId),["02.2","01"]);
assert(!storage.get(hintsKey).includes("classCode"));
assert.equal(disposed,1);
assert(!JSON.stringify([...storage]).includes("fixture"));
const count=loginCount;
assert.equal((await authApi.getStudentSession()).classCode,"CLSA");
const items=await authApi.listStudentClasses();
assert.equal(items.length,2);
assert.equal(items[1].studentLoginId,"02");
assert(items[1].linked && !items[0].linked);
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
console.log("Class library passed: nested search, ID-only login, isolated account linking, roster, paged files, preview, load and unlink (local SDK fixture).");
