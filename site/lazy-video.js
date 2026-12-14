// Clips marked data-lazy load and play only while on screen (2026-12-04, page speed): before this, every
// autoplaying clip on the page downloaded as soon as it opened. Off screen they pause, which also saves battery.
// A clip's first picture can wait too (data-poster in place of poster, 2026-12-14): it loads once the clip is within
// about a screen of being seen. With Reduce Motion on, nothing here plays: styles.css shows each clip's still
// picture instead, and a clip hidden that way never loads at all. Journal posts use this for their clips too.
(function () {
  var clips = document.querySelectorAll("video[data-lazy]");
  var still = false;
  try { still = matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) {}
  function poster(v) { if (v.dataset.poster && !v.getAttribute("poster")) v.poster = v.dataset.poster; }
  function play(v) { poster(v); v.preload = "auto"; var p = v.play(); if (p && p.catch) p.catch(function () {}); }
  if (!("IntersectionObserver" in window)) { clips.forEach(still ? poster : play); return; }
  var near = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) { if (e.isIntersecting) { poster(e.target); near.unobserve(e.target); } });
  }, { rootMargin: "100% 0px" });
  var seen = still ? null : new IntersectionObserver(function (entries) {
    entries.forEach(function (e) { if (e.isIntersecting) play(e.target); else e.target.pause(); });
  }, { rootMargin: "200px 0px" });
  clips.forEach(function (v) { near.observe(v); if (seen) seen.observe(v); });
})();
