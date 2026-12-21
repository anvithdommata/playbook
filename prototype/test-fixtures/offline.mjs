// Preload during verification so a missing fetch stub fails even if callers catch the error.
const localFetch=globalThis.fetch;
globalThis.fetch=(input,...args)=>{
 const url=new URL(input?.url??input);
 if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname)){
  console.error('Unexpected external fetch',url.hostname);
  process.exitCode=1;
  throw Error('External fetch disabled in tests');
 }
 return localFetch(input,...args);
};
