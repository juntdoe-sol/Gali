// On a phone, Gali opened from the Home Screen (or once with ?phone=1) runs in the phone layout instead of
// showing "Play on a computer". Runs before the game's bundle, which reads ?phone=1 when it loads.
(function () {
  try {
    if (!/iPhone|iPad|iPod|Android/i.test(navigator.userAgent || '')) return;
    var KEY = 'gali-phone-mode';
    if (/[?&](phone|land)=1\b/.test(location.search)) { localStorage.setItem(KEY, '1'); return; }
    var homeScreen = navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
    if (homeScreen || localStorage.getItem(KEY) === '1') {
      var u = new URL(location.href);
      u.searchParams.set('phone', '1');
      history.replaceState(history.state, '', u.toString());
    }
  } catch (e) {}
})();
