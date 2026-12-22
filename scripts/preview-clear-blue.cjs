// Local UI review only. Mock API modules never enter public/ or production.
// Run: node scripts/preview-clear-blue.cjs   (http://127.0.0.1:4317)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const previewLibrary = require('./preview-class-library.cjs');
const root = path.resolve(__dirname, '../public');
const api = `
export const supabaseEnabled = true;
const profile = {id:'11111111-1111-4111-8111-111111111111',role:'teacher',display_name:"高橋先生"};
const student = {classCode:'DEMO',studentLoginId:'04',displayName:'佐藤 葵'};
const classes=['物理基礎','数学Ⅱ','英語コミュニケーション','現代の国語','化学基礎','地理総合'].map((name,i)=>({
  id:String(i+1),class_code:['DEMO','MATH2','ENG2','LANG2','CHEM2','GEO2'][i],
  name:name+'　2年1組',studentLoginId:'04',displayName:student.displayName,studentId:'student-4'
}));
const names=['青木 陽菜','伊藤 健','加藤 凛','佐藤 葵','鈴木 蓮','田中 美咲','中村 悠','山本 翔'];
const roster=names.map((display_name,i)=>({display_name,student_login_id:String(i+1).padStart(2,'0'),id:'student-'+(i+1),active:true}));
const files=['運動と力','斜面の実験','波の重ね合わせ','自由落下','水平投射','速度と時間','斜面上の運動','波の基本'].map((fileName,i)=>({
 fileName,fileId:String(i),sample:i%5,folderPath:['力学/運動','実験レポート','波動','力学/運動','力学/運動'][i]||'',
 lastUpdated:'2026-12-'+String(21-i*2).padStart(2,'0')+'T10:24:00'
}));
function page(file) {
 const i=file.sample, points=Array.from({length:70},(_,n)=>({x:100+n*9,y:[370-n*3,375-n*2,275-85*Math.sin(n*.18),380-n*n*.05,150+n*n*.05][i]}));
 return {objects:[{id:"title",kind:"text",text:file.fileName,x:76,y:32,width:630,height:100,fontSize:47,bold:true,color:"#192e52"},
 {id:"note",kind:"sticky",text:['速さの変化','測定結果','振幅と周期','落下距離','初速度'][i],x:162,y:139,width:160,height:65,fontSize:22,fill:i%2?'#d7f4ff':'#fef3c7'}],
 strokes:[{id:1,points,color:['#192e52','#087f82','#246bf2','#cf5858','#206cbe'][i],width:4},
 {id:2,points:[{x:100,y:110},{x:100,y:400}],color:'#192e52',width:3},
 {id:3,points:[{x:100,y:400},{x:760,y:400}],color:'#192e52',width:3}]};
}
export const authApi = {
 listStudentClasses:async()=>classes,
 joinStudentClass:async (code,separate)=>{
   if(code==='TAKEN'&&!separate)return 'conflict';
   if(code!=='NEWCLASS')throw new Error('クラスコードを確認してください。');
   classes.push({...classes[0],name:'新しい授業',class_code:code,id:'new-class',studentId:'new-student'});
 },
 linkStudentClass:async()=>{throw new Error('プレビューでは連携できません。')},
 unlinkStudentClass:async()=>{throw new Error('プレビューでは解除できません。')},
 getProfile:async()=>profile,signOut:async()=>{},
 getStudentSession:async()=>location.search.includes('login')?null:student,
 signInStudent:async({classCode,studentLoginId})=>{
   history.replaceState(null,'',location.pathname);
   return {...student,studentLoginId:classCode?studentLoginId+'.2':studentLoginId,usedOldLogin:!!classCode};
 },signInTeacher:async()=>profile,
 signUpTeacher:async()=>{throw new Error('プレビューではアカウントを作成しません。');}
};
export const getStudentLoginHints=()=>[];
export const boardApi={enabled:true,hydrateDraftAssets:async boardData=>({boardData,failedAssetPaths:[]}),
 ...(${previewLibrary})(files,page)};
export const managementApi={listClasses:async()=>classes,listStudents:async()=>roster,setCodeJoin:async(id,enabled)=>enabled};
export const assignmentApi={listTeacherAssignments:async()=>[],listPendingStudentAssignments:async()=>({assignments:[]})};
export function createRealtimeBridge(){const handlers=new Map();let lessonImage;return {connected:true,
 on(name,fn){handlers.set(name,fn);},
 async emit(name,payload){
  if(name==='teacher-start-class')setTimeout(()=>handlers.get('teacher-class-started')?.(payload),0);
  if(name==='start-monitoring')setTimeout(()=>{
   const canvas=document.getElementById('whiteboard');
   const index=Number(payload.studentSocketId.split('-').pop());
   handlers.get('student-screen-update')?.({...payload,nickname:'生徒'+String(index+1).padStart(2,'0'),viewport:{width:canvas.clientWidth,height:canvas.clientHeight,scale:1,offsetX:0,offsetY:0},
    mode:['whiteboard','notebook','screen'][index%3],dataUrl:lessonImage,
    boardData:canvas.whiteboardInstance.exportBoardData(),boardRevision:1});
  },80);
  if(name==='joinAsTeacher')setTimeout(()=>{
   const students=Array.from({length:6},(_,i)=>({socketId:'demo-'+i,nickname:'生徒'+String(i+1).padStart(2,'0'),mode:['whiteboard','notebook','screen'][i%3]}));
   handlers.get('student-list-update')?.(students);
   const dataUrl=lessonImage=document.getElementById('whiteboard').toDataURL();
   students.forEach(s=>handlers.get('student-thumbnail')?.({...s,dataUrl,viewport:{width:innerWidth,height:innerHeight,scale:1,offsetX:0,offsetY:0}}));
  },800);
  return true;
 }}};
`;
const formApi = `export const formApi={enabled:true,listTemplates:async()=>[],listRunHistory:async()=>[],getActiveRun:async()=>null,
 getRoster:async()=>[],getResponses:async()=>[],listMyRunHistory:async()=>[],getMyResponses:async()=>[],
 subscribeToResponses:()=>()=>{}};`;
const demo = `
sessionStorage.setItem('classWhiteboard.teacherSelectedClass.v1','DEMO');
// Paint actual editable board objects, not a screenshot background.
window.addEventListener('load',()=>{
 const interval=setInterval(()=>{
 if(location.search.includes('lesson')){
   const tile=document.querySelector('.lib-class');
   if(tile){if(!tile.closest('[inert]'))tile.click();return;}
   if(!document.querySelector('.lib-files'))return;
   document.querySelector('.mode-btn')?.click();
 }
 const wb=document.getElementById('whiteboard')?.whiteboardInstance;
 if(!wb)return;clearInterval(interval);
 if(!location.search.includes('lesson'))return;
 const draft=wb.exportBoardData();
 draft.pages=draft.pages.slice(0,1);draft.pages[0].name='導入';
 draft.pages[0].boardData.objects=[
 {id:'lesson-title',kind:'text',text:'運動と力',x:265,y:140,width:460,height:90,fontSize:52,color:'#192e52',fontFamily:'sans-serif',bold:true},
 {id:'lesson-subtitle',kind:'text',text:'速さの変化をグラフで考えよう',x:265,y:235,width:650,height:55,fontSize:26,color:'#192e52',fontFamily:'sans-serif'},
 {id:'note-one',kind:'sticky',text:'気づいたこと\\n\\n同じ時間で、\\n同じだけ速くなる',x:770,y:345,width:225,height:215,fontSize:22,color:'#192e52',fill:'#FEF3C7'},
 {id:'note-two',kind:'sticky',text:'考えてみよう\\n\\nグラフの傾きは\\n何を表す？',x:1030,y:345,width:225,height:215,fontSize:22,color:'#192e52',fill:'#E0F2FE'},
 {id:'axis-y-label',kind:'text',text:'速さ',x:290,y:335,width:80,height:40,fontSize:22,color:'#192e52'},
 {id:'axis-x-label',kind:'text',text:'時間',x:640,y:620,width:80,height:40,fontSize:22,color:'#192e52'}
 ];
 draft.pages[0].boardData.strokes=[
 {id:'graph-y',points:[{x:355,y:350},{x:355,y:610}],color:'#192e52',width:3},
 {id:'graph-x',points:[{x:355,y:610},{x:700,y:610}],color:'#192e52',width:3},
 {id:'graph-line',points:[{x:355,y:610},{x:675,y:405}],color:'#192e52',width:3}
 ];
 wb.restoreBoardDraft(draft);wb.addPage('考察');wb.addPage('まとめ');wb.selectPage(wb.getPages()[0].id);wb.markSaved();
 },80);
});
`;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  res.setHeader('Cache-Control','no-store');
  if (url.pathname === '/js/supabase-api.js' || url.pathname === '/js/form-api.js') {
    res.setHeader('Content-Type','text/javascript; charset=utf-8');
    return res.end(url.pathname.endsWith('supabase-api.js') ? api : formApi);
  }
  // Do not load a local production configuration or make calls to remote data.
  if (['/js/app-config.js','/js/local-config-loader.js','/js/legacy-socket-loader.js'].includes(url.pathname)) {
    res.setHeader('Content-Type','text/javascript'); return res.end('');
  }
  const file = path.resolve(root, '.' + (url.pathname === '/' ? '/teacher.html' : decodeURIComponent(url.pathname)));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end(); }
  res.setHeader('Content-Type', file.endsWith('.html') ? 'text/html; charset=utf-8' : /\.m?js$/.test(file) ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.png') ? 'image/png' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream');
  if (file.endsWith('.html')) {
    let html = fs.readFileSync(file,'utf8');
    html = html.replace('</head>', '<script>'+demo+'</script></head>');
    return res.end(html);
  }
  fs.createReadStream(file).pipe(res);
});
module.exports = server;
if (require.main === module) server.listen(4317,'127.0.0.1',()=>console.log('Mock-data UI preview: http://127.0.0.1:4317/teacher.html?lesson=1'));
