/* Real network transport (socket.io). The test build swaps this file for an in-browser one. */
/* global io */
window.BD_createTransport = function () {
  const s = io({ transports: ['websocket', 'polling'] });
  return {
    on: (ev, fn) => s.on(ev, fn),
    emit: (ev, data) => s.emit(ev, data),
    onStatus: fn => {
      s.on('connect', () => fn(true));
      s.on('disconnect', () => fn(false));
    }
  };
};
