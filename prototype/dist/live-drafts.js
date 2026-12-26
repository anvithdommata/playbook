// Reconnect and heartbeat messages carry only the current database revision.
export function applyDraftEvent(state, event) {
  const revision = state.draft?.revision ?? 0;
  if (event.sync !== undefined) return event.sync > revision ? null : state;
  if (event.revision <= revision) return state;
  if (event.revision !== revision + 1) return null;
  const { teams, rounds, clock, status, deadline, count, pick, phase, onClock } = event;
  const draft = state.draft || { teams, rounds, clock, picks: [] };
  const picks = pick ? [...draft.picks, pick] : draft.picks.slice(0, count);
  if (picks.length !== count) return null;
  return { draft: { ...draft, status, deadline, picks, revision: event.revision }, phase, onClock };
}

export function watchDraft({league, initial, mounted, read, render, error}) {
  let state = initial, socket, retry, expiry, attempts = 0, stopped = false, connected = false;
  let loading, required = 0;
  function show(next) {
    state = next;
    render(state);
    clearTimeout(expiry);
    if (state.phase === 'ACTIVE' && state.draft.deadline) {
      expiry = setTimeout(() => show({...state, phase:'AWAITING_AUTOPICK'}),
        Math.max(0, state.draft.deadline - Date.now()));
    }
  }
  function reload() {
    if (loading) return;
    loading = read().then(next => {
      if (!stopped && (next.draft?.revision ?? 0) >= (state.draft?.revision ?? 0)) show(next);
    }).catch(error).finally(() => {
      loading = null;
      if (!stopped && required > (state.draft?.revision ?? 0)) socket?.close();
    });
  }
  function connect() {
    if (!mounted()) return stop();
    show(state);
    if (!globalThis.WebSocket) return;
    const url = new URL('/ws', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('league', league);
    socket = new WebSocket(url);
    socket.onmessage = ({data}) => {
      if (!mounted()) return stop();
      connected = true;
      attempts = 0;
      const event = JSON.parse(data);
      const next = applyDraftEvent(state, event);
      if (!next) {
        required = Math.max(required, event.sync ?? event.revision);
        reload();
      } else if (next !== state) show(next);
    };
    socket.onclose = () => {
      connected = false;
      if (!stopped) retry = setTimeout(connect,
        Math.min(30000, 1000 * 2 ** attempts++) * (0.5 + Math.random()));
    };
  }
  const poll = setInterval(() => {
    if (!mounted()) return stop();
    if (!connected && !document.hidden && !document.activeElement?.closest('#native-draft-state form')) reload();
  }, 5000);
  // The panel is inserted by the caller after its render promise resolves.
  retry = setTimeout(connect, 0);
  function stop() {
    stopped = true;
    clearInterval(poll);
    clearTimeout(retry);
    clearTimeout(expiry);
    socket?.close();
  }
  return stop;
}
