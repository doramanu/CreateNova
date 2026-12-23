// Runs before the page paints so the chosen theme shows without a flash. Dark (aurora) unless the creator chose light.
(function () {
  var saved = null;
  try { saved = localStorage.getItem('cn-theme'); } catch (e) { /* storage blocked: use the default */ }
  document.documentElement.dataset.theme = saved === 'light' ? 'light' : 'dark';
})();
