// Tells the local server this office tab is still open. When the tab closes, pings stop
// and the server shuts itself down (see server.js).
(function () {
  function ping() {
    fetch('/api/ping', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', keepalive: true, cache: 'no-store' }).catch(function () {});
  }
  ping();
  setInterval(ping, 5000);
})();
