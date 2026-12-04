// Clips marked data-lazy load and play only while on screen (2026-12-04, page speed): before this, every
// autoplaying clip on the page downloaded as soon as it opened. Off screen they pause, which also saves battery.
(function () {
  var clips = document.querySelectorAll("video[data-lazy]");
  function play(v) { v.preload = "auto"; var p = v.play(); if (p && p.catch) p.catch(function () {}); }
  if (!("IntersectionObserver" in window)) { clips.forEach(play); return; }
  var seen = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) { if (e.isIntersecting) play(e.target); else e.target.pause(); });
  }, { rootMargin: "200px 0px" });
  clips.forEach(function (v) { seen.observe(v); });
})();
