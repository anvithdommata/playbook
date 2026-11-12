// Small explicit state machine for UI flows.
// Each state lists the events it accepts and the state each event leads to. An event the
// current state does not list is ignored and send() returns false, so a late network
// response or a double click cannot push a flow into a state it should not reach.
//
//   const m=machine('idle',{idle:{load:'loading'},loading:{ok:'ready',fail:'failed'},ready:{},failed:{load:'loading'}});
//   m.send('load'); m.is('loading') // true
export function machine(initial,states,onChange){
 let state=initial;
 return {
  get state(){return state},
  is:(...names)=>names.includes(state),
  can:event=>Object.hasOwn(states[state]||{},event),
  send(event){
   const to=states[state]?.[event];if(to===undefined)return false;
   const from=state;state=to;onChange?.(to,from,event);return true;
  }
 };
}
