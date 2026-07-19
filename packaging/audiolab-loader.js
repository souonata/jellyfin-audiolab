/* AudioLab loader — classic script, injected before </body> WITHOUT defer.
 *
 * Why this file exists at all, instead of injecting the ES module directly:
 * a <script type="module"> is deferred by specification. It would therefore run
 * after jellyfin-web's own deferred bundles, which is the wrong side of the race we
 * care about. This file is classic and non-deferred, so it executes during parse.
 *
 * It does exactly one time-critical thing — put <audio class="mediaPlayerAudio">
 * into the DOM — and then loads the real code as a module.
 *
 * htmlAudioPlayer resolves its element as
 *   this._mediaElement || document.querySelector('.mediaPlayerAudio') || <create>
 * so an element that is already there gets adopted. Verified on a live server:
 * after playback started there was exactly one <audio> and it was ours.
 *
 * Measured caveat: at page load the element does not exist yet (Jellyfin creates it
 * lazily on first play), so in practice even a deferred script would win. This is
 * belt and braces, and it costs ~1 KB.
 *
 * AudioLab is unofficial and not affiliated with or endorsed by the Jellyfin project.
 */
(function () {
  'use strict';
  var BASE = document.currentScript && document.currentScript.src
    ? document.currentScript.src.replace(/\/[^/]*$/, '/')
    : 'audiolab/';

  try {
    if (!document.querySelector('audio.mediaPlayerAudio')) {
      var el = document.createElement('audio');
      el.classList.add('mediaPlayerAudio', 'hide');
      (document.body || document.documentElement).appendChild(el);
      window.__audiolabPreclaimed = true;
    }
  } catch (e) {
    // Never let this break page load; the module can still recover later.
    if (window.console) console.warn('[AudioLab] pre-claim skipped:', e && e.message);
  }

  var s = document.createElement('script');
  s.type = 'module';
  s.src = BASE + 'web-extension/main.js';
  s.onerror = function () {
    if (window.console) console.warn('[AudioLab] main module failed to load; Jellyfin is unaffected');
  };
  (document.head || document.documentElement).appendChild(s);
})();
