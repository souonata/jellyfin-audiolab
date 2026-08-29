/** Integration with Jellyfin's short-lived HTML video element.
 *
 * Jellyfin 10.11 creates <video class="htmlvideoplayer"> only after Play is chosen,
 * then removes it when playback is destroyed. Unlike the persistent music element it
 * cannot be pre-created: HtmlVideoPlayer keeps the element in a private field and only
 * initialises that field on its own creation path. We therefore observe insertion,
 * wait until `loadstart` makes the real URL/CORS policy inspectable, and claim exactly
 * that element before decoded audio starts flowing.
 */

export const VIDEO_SELECTOR = 'video.htmlvideoplayer';

function isCrossOrigin(src, pageOrigin) {
  if (!src || !pageOrigin || /^(blob:|data:|mediastream:)/i.test(src)) return false;
  try { return new URL(src, pageOrigin).origin !== pageOrigin; }
  catch { return true; }
}

/**
 * Check the irreversible MediaElementAudioSource claim before making it.
 * Safari is refused as a whole for this first video release: Jellyfin assigns the
 * source after creating the element, and WebKit's HLS path can emit permanent digital
 * silence. Chromium/Firefox cross-origin streams still require an explicit CORS mode.
 */
export function videoEligibility(element, {
  pageOrigin = location.origin,
  isSafari = /^((?!chrome|android).)*safari/i.test(navigator.userAgent),
} = {}) {
  if (!element) return { ok: false, retry: false, reason: 'video element is missing' };
  if (isSafari) {
    return { ok: false, retry: false,
             reason: 'video audio processing is not yet safe in Safari' };
  }

  const src = element.currentSrc || element.src || element.getAttribute?.('src') || '';
  if (!src) return { ok: false, retry: true, reason: 'video source is not assigned yet' };
  if (isCrossOrigin(src, pageOrigin) && !element.crossOrigin) {
    return { ok: false, retry: false,
             reason: 'cross-origin video without CORS would output silence' };
  }
  if (element.remote && element.remote.state === 'connected') {
    return { ok: false, retry: true, reason: 'video is routed to an external device' };
  }
  return { ok: true, src };
}

/**
 * Observe creation/removal of Jellyfin video elements.
 *
 * `onSourceReady` is called from the loadstart event and must perform the one-shot
 * createMediaElementSource call synchronously. Its return value may set `retry:true`
 * when a later loadstart should be allowed to try again.
 */
export function watchVideoElements({
  document: doc = document,
  onSourceReady = () => ({ ok: false }),
  onActive = () => {},
  onRemoved = () => {},
} = {}) {
  const records = new Map();

  const bind = (element) => {
    if (!element || records.has(element)) return;
    const record = { claimed: false, sourceReady: null, active: null };

    const sourceReady = () => {
      if (record.claimed) return;
      let result;
      try { result = onSourceReady(element) || { ok: false }; }
      catch (error) { result = { ok: false, retry: false, reason: String(error) }; }
      if (result.ok) record.claimed = true;
      else if (result.retry === false) record.claimed = true; // a deliberate permanent refusal
    };
    const active = () => { try { onActive(element); } catch { /* never disturb playback */ } };

    record.sourceReady = sourceReady;
    record.active = active;
    records.set(element, record);

    // The observer can start after a deep-linked video already received its source.
    if (element.currentSrc || element.src || element.getAttribute?.('src')) sourceReady();
  };

  const scan = () => {
    for (const element of doc.querySelectorAll(VIDEO_SELECTOR)) bind(element);
    for (const [element, record] of records) {
      if (element.isConnected) {
        // Jellyfin can create the video first and its OSD much later. Reasserting the
        // active element on later DOM mutations gives the UI another idempotent mount
        // opportunity without ever claiming a second MediaElementAudioSource.
        if (!record.claimed &&
            (element.currentSrc || element.src || element.getAttribute?.('src'))) {
          record.sourceReady();
        }
        if (record.claimed && !element.paused && element.readyState >= 2) record.active();
        continue;
      }
      records.delete(element);
      try { onRemoved(element); } catch { /* never disturb page teardown */ }
    }
  };

  // Capture media lifecycle events at the document boundary. This also covers the
  // race where loadstart fires before MutationObserver has had a chance to bind.
  const onMediaEvent = (event) => {
    const element = event.target;
    if (!element?.matches?.(VIDEO_SELECTOR)) return;
    bind(element);
    const record = records.get(element);
    if (!record) return;
    if (event.type === 'loadstart') record.sourceReady();
    else record.active();
  };

  doc.addEventListener('loadstart', onMediaEvent, true);
  doc.addEventListener('playing', onMediaEvent, true);
  doc.addEventListener('play', onMediaEvent, true);

  scan();
  const observer = new MutationObserver(scan);
  observer.observe(doc.documentElement || doc.body, { childList: true, subtree: true });

  return () => {
    observer.disconnect();
    doc.removeEventListener('loadstart', onMediaEvent, true);
    doc.removeEventListener('playing', onMediaEvent, true);
    doc.removeEventListener('play', onMediaEvent, true);
    records.clear();
  };
}
