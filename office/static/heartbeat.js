// Tells the local server this office tab is still open. When the tab closes, pings stop
// and the server shuts itself down (see server.js).
(function () {
  function ping(first) {
    fetch('/api/ping', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ first: first === true }), keepalive: true, cache: 'no-store' }).catch(function () {});
  }
  ping(true);
  setInterval(ping, 5000);
})();
