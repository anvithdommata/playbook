import {Client} from 'langsmith';
import {RunTree} from 'langsmith/run_trees';

// Explicit metadata-only traces. Global LangChain auto-tracing stays disabled.
// The SDK reuses and refreshes the OAuth profile created by `langsmith auth login`.
export async function startAssistantTrace(config,details,{client}={}){
 if(!config.tracingEnabled)return null;
 try{
  client??=new Client({timeout_ms:2500,autoBatchTracing:false,callerOptions:{maxRetries:0},omitTracedRuntimeInfo:true});
  const inputs={task:details.task,model:config.model,thinking:config.thinking,promptVersion:details.promptVersion,questionChars:details.questionChars,evidenceChars:details.evidenceChars,hasLeague:!!details.hasLeague,tools:details.tools||[]};
  const run=new RunTree({name:'Playbook assistant',run_type:'chain',project_name:config.tracingProject||'Playbook Assistant',client,tracingEnabled:true,inputs,tags:['playbook','redacted'],metadata:{mode:details.mode,provider:details.provider,model:config.model,thinking:config.thinking,promptVersion:details.promptVersion,privacy:'metadata-only'}});
  await client.createRun(run.toJSON());
  return {id:run.id,async finish(result){try{
   const outputs={status:result.status,statusCode:result.statusCode??null,inputTokens:result.inputTokens??null,outputTokens:result.outputTokens??null,answerChars:result.answerChars??0};
   const error=result.status==='error'?`Assistant error (${result.statusCode||502})`:undefined;
   await run.end(outputs,error);await client.updateRun(run.id,{outputs,error,end_time:new Date().toISOString()});
  }catch{console.warn('LangSmith trace completion unavailable');}}};
 }catch{console.warn('LangSmith tracing unavailable; assistant continues');return null;}
}
