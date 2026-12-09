// Tells the local server this office tab is still open. When the tab closes, pings stop
// and the server shuts itself down (see server.js).
(function () {
  var build = null;
  // Every open view (laptop window, phone) compares its build with the server's; a different build reloads the page so all views run the same code.
  function ping(first) {
    fetch('/api/ping', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ first: first === true }), keepalive: true, cache: 'no-store' })
      .then(function (r) {
        if (r.status === 401) { location.replace('/login.html'); return null; }   // remote session expired
        if (!r.ok) return null;
        return r.json();
      }).then(function (j) { if (j && j.build) { if (build && build !== j.build) location.reload(); build = j.build; } }).catch(function () {});
  }
  ping(true);
  setInterval(ping, 5000);
})();
