import {createRequire} from "node:module";
import {execFileSync} from "node:child_process";
import {resolve,relative} from "node:path";
import {compileFunction} from "node:vm";
const req = createRequire(resolve('package.json'));
const {build} = req("esbuild");
const {createElement}=req("react");
const {renderToStaticMarkup}=req("react-dom/server");
const git=(...args)=>execFileSync("git",args,{encoding:"utf8"}).trim();
// This is an opt-in CPU comparison using the same pinned local packages
// and fixtures for both revisions. It excludes layout, media and requests.
const revision = "d126fd9";
const base = new Set(git("diff","--name-only",revision,"--","src").split("\n"));
console.log(process.version,revision, "vs working tree");
async function compile(before) {
  const {outputFiles}=await build({
    stdin:{resolveDir:process.cwd(), contents:`
      export { attention } from "./src/screen/attention";
      export { briefing } from "./src/screen/home-plan";
      export { AttentionHome } from "./src/screen/attention-home";
      export { HostContext } from "./src/screen/context";
    `},
    platform:"node",format:"cjs",jsx:"automatic",packages:"external",bundle:true,write:false,outfile:"home.cjs",
    plugins:before?[{name:"base",setup(b){b.onLoad({filter:/\/src\/.*\.tsx?$/},({path})=>{
      const file=relative(process.cwd(),path);
      if(!base.has(file))return;
      return {loader:file.endsWith("tsx")?"tsx":"ts",contents:git("show",revision+":"+file)};
    })}}]:[],
  });
  const m={};
  compileFunction(outputFiles[0].text,["module","require","localStorage"])(m,req,{getItem:()=>null});
  const {attention,briefing,AttentionHome,HostContext}=m.exports;
  const now=new Date(2026,11,16,12);
  const offset=(mins)=>new Date(+now+60000*mins).toISOString();
  const calendar={id:"googlecalendar",name:"Google Calendar",toolkit:"googlecalendar",home:true,connected:true,
    glance:{title:"Today",items:[{label:"Dinner with friends",at:offset(37),endsAt:offset(97)},
      {label:"Photography workshop",at:offset(127),endsAt:offset(167)}]}};
  const host=(cards)=>({
    owner:"test",integrations:true, configured:true,
    settings:{ready:true,prefs:{widgets:{timers:true,sounds:true},tools:{composio:true,web:false,weather:false}}},
    connections:{owner:"test",enabled:true,accounts:cards,cards,updatedAt:now.toISOString()},
    workspace:{recent:[]},spaces:{entries:[]},saved:{items:[]}, homeCache:{store:{keyFor:()=>"daily"}},
    timers:{items:[]}, sounds:{playing:false},
  });
  const views=[host([]),host([calendar])];
  return i=>{
    const h=views[i];
    const props={items:attention(h,now,{}),brief:briefing(now),now:+now};
    return renderToStaticMarkup(createElement(HostContext.Provider,{value:h},createElement(AttentionHome,props)));
  };
}
const runs=await Promise.all([compile(true),compile(false)]);
for (const i of [0,1]) {
  const totals=[[],[]];
  for(let index=-150;index<800;index++){
    for(let j=0;j<2;j++){
      const which=(j+Math.abs(index))%2;
      const start=performance.now();
      const markup=runs[which](i);
      const elapsed=performance.now()-start;
      if(index>=0) totals[which].push(elapsed);
      if (index === 0 && i && !markup.includes("Dinner with friends")) throw Error("Missing appointment");
    }
  }
  for(let j=0;j<2;j++){
    const sorted=totals[j].slice().sort((a,b)=>a-b);
    console.log(i===0?"quiet":"calendar",j===0?"before":"after","median",sorted[400],"p95",sorted[760]);
  }
}
