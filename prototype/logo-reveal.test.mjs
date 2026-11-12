import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const code=await readFile(new URL('./dist/logo-reveal.js',import.meta.url),'utf8');
function harness({reload=false,reduced=false,blocked=false}={}){const data=new Map(),state={added:0,removed:0,timer:null};const context=vm.createContext({sessionStorage:{getItem:k=>{if(blocked)throw Error('unavailable');return data.get(k)},setItem:(k,v)=>data.set(k,v)},performance:{getEntriesByType:()=>[{type:reload?'reload':'navigate'}]},matchMedia:()=>({matches:reduced}),document:{createElement:()=>({setAttribute(){},remove(){state.removed++}}),body:{append(){state.added++}}},setTimeout:fn=>{state.timer=fn;return 1},clearTimeout(){},addEventListener(){}});return {context,state,data}}
const h=harness();vm.runInContext(code,h.context);assert.equal(h.state.added,1);vm.runInContext(code,h.context);assert.equal(h.state.added,1,'same tab session must not replay');h.state.timer();assert.equal(h.state.removed,1);
for(const options of [{reload:true},{reduced:true},{blocked:true}]){const x=harness(options);vm.runInContext(code,x.context);assert.equal(x.state.added,0)}
console.log('PASS: opening reveal runs once per tab session, skips reloads and reduced motion, removes on timeout and skips when session storage is unavailable.');
