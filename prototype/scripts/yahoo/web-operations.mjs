import {saveSite,loadSite,parseSite} from 'api-anything';
// App-owned operations only. No browser/cookie escalation, writes or auto-learning in HTTP handlers.
const name='playbook-espn-public';
const root='https://site.api.espn.com';
const operations=['scoreboard','news'].map(op=>({name:op,description:'Public NFL '+op,request:{method:'GET',url:root+'/apis/site/v2/sports/football/nfl/'+op,headers:{accept:'application/json'}},slots:[],volatile:[],params:[],readOnly:true,minTier:1,learnedLoggedIn:false,trigger:{url:'https://www.espn.com/nfl/'},response:{format:'json'}}));
let registered=false;
export async function publicFootballOperation(op,{fetcher=fetch}={}){
 if(!operations.some(x=>x.name===op))throw Error('Unsupported public operation');
 if(!registered){const spec=parseSite({name,displayName:'Playbook public NFL',baseUrl:root,operations});saveSite(spec);registered=true;}
 const spec=loadSite(name)?.site.operations.find(x=>x.name===op);if(!spec?.readOnly||spec.request.method!=='GET'||spec.request.url!==operations.find(x=>x.name===op).request.url)throw Error('Public operation spec changed; review it before use');
 // call() caps agent-facing JSON at 20k characters and cuts nested game arrays.
 // Keep registered read-only recipes but consume the complete provider response.
 const response=await fetcher(spec.request.url,{method:'GET',headers:{accept:'application/json'},signal:AbortSignal.timeout(12000)});
 if(!response.ok)throw Error('Public operation unavailable: '+response.status);return response.json();
}
