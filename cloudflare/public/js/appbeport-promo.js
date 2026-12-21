/**
 * AppBePort 1-File Promo SDK for Web / PWA (JavaScript)
 * - Zero dependencies / Non-tracking (no cookies, no device IDs)
 * - Auto platform detection (ios / android / desktop)
 * - Image preload before display, 3s timeout silent fail-safe
 * - Client-side frequency capping via localStorage (maxPerHour / maxPerDay)
 *
 * Usage:
 *   <script src="https://asobeport-e327a.web.app/appbeport/sdk/appbeport-promo.js"></script>
 *   <script>
 *     AppBePortPromo.showIfEligible({
 *       appId: 'YOUR_APP_ID',
 *       appKey: 'YOUR_APP_KEY',
 *       genre: 'utility',
 *       maxPerHour: 1,
 *       maxPerDay: 2,
 *       testMode: true // 本番公開時は false に変更
 *     });
 *   </script>
 */
(function (global) {
  'use strict';

  var DEFAULT_API_BASE = 'https://asobeport-e327a.web.app/api/appbeport';
  var STORAGE_KEY = 'abp_promo_shown_ts_v1';
  var MODAL_ID = 'abp-web-promo-backdrop';

  function detectPlatform() {
    var ua = (global.navigator && global.navigator.userAgent) || '';
    if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
    if (/Android/i.test(ua)) return 'android';
    return 'desktop';
  }

  function readHistory() {
    try {
      var raw = global.localStorage.getItem(STORAGE_KEY);
      var parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter(function (n) { return typeof n === 'number'; }) : [];
    } catch (_) {
      return [];
    }
  }

  function writeHistory(list) {
    try {
      var cutoff = Date.now() - 24 * 60 * 60 * 1000;
      var pruned = list.filter(function (t) { return t > cutoff; });
      global.localStorage.setItem(STORAGE_KEY, JSON.stringify(pruned));
    } catch (_) {}
  }

  function canShowNow(maxPerHour, maxPerDay) {
    var now = Date.now();
    var list = readHistory();
    var lastHour = list.filter(function (t) { return now - t < 60 * 60 * 1000; }).length;
    var lastDay = list.filter(function (t) { return now - t < 24 * 60 * 60 * 1000; }).length;
    return lastHour < maxPerHour && lastDay < maxPerDay;
  }

  function markShown() {
    var list = readHistory();
    list.push(Date.now());
    writeHistory(list);
  }

  function fetchWithTimeout(url, options, timeoutMs) {
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, timeoutMs) : null;
    var opts = Object.assign({}, options || {}, controller ? { signal: controller.signal } : {});
    return fetch(url, opts).finally(function () {
      if (timer) clearTimeout(timer);
    });
  }

  function preloadImage(src, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      var done = false;
      var timer = setTimeout(function () {
        if (!done) {
          done = true;
          reject(new Error('Image timeout'));
        }
      }, timeoutMs);
      img.onload = function () {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve();
        }
      };
      img.onerror = function () {
        if (!done) {
          done = true;
          clearTimeout(timer);
          reject(new Error('Image load failed'));
        }
      };
      img.src = src;
    });
  }

  function postEvent(apiBase, path, token) {
    try {
      fetch(apiBase + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: token }),
        keepalive: true,
      }).catch(function () {});
    } catch (_) {}
  }

  function renderModal(ad, token, apiBase) {
    if (!global.document || global.document.getElementById(MODAL_ID)) return;

    var doc = global.document;
    var backdrop = doc.createElement('div');
    backdrop.id = MODAL_ID;
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.style.cssText =
      'position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,0.62);' +
      'display:flex;align-items:center;justify-content:center;padding:20px;' +
      'box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;';

    var card = doc.createElement('div');
    card.style.cssText =
      'position:relative;width:100%;max-width:340px;background:#ffffff;border-radius:18px;' +
      'padding:14px;box-shadow:0 20px 50px rgba(0,0,0,0.35);text-align:center;box-sizing:border-box;';

    var closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '閉じる');
    closeBtn.textContent = '×';
    closeBtn.style.cssText =
      'position:absolute;top:-14px;right:-14px;width:40px;height:40px;border-radius:999px;' +
      'border:2px solid #0f172a;background:#ffffff;color:#0f172a;font-size:24px;line-height:1;' +
      'font-weight:700;cursor:pointer;display:flex;align-items:center;justify-content:center;' +
      'box-shadow:0 4px 12px rgba(0,0,0,0.25);padding:0;';

    var imgWrap = doc.createElement('a');
    imgWrap.href = ad.targetUrl || '#';
    imgWrap.target = '_blank';
    imgWrap.rel = 'noopener noreferrer';
    imgWrap.style.cssText =
      'position:relative;display:block;width:100%;aspect-ratio:1/1;border-radius:12px;' +
      'overflow:hidden;background:#f1f5f9;text-decoration:none;';

    var img = doc.createElement('img');
    img.src = ad.imageUrl;
    img.alt = ad.name || 'PR';
    img.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block;';

    var prBadge = doc.createElement('span');
    prBadge.textContent = 'PR';
    prBadge.style.cssText =
      'position:absolute;top:8px;left:8px;background:rgba(15,23,42,0.78);color:#ffffff;' +
      'font-size:11px;font-weight:800;padding:2px 7px;border-radius:6px;letter-spacing:0.06em;';

    var title = doc.createElement('div');
    title.textContent = ad.name || '';
    title.style.cssText =
      'margin-top:10px;font-size:14px;font-weight:700;color:#0f172a;' +
      'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';

    function closeModal() {
      if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
      doc.removeEventListener('keydown', onKeyDown);
    }

    function onKeyDown(e) {
      if (e.key === 'Escape') closeModal();
    }

    closeBtn.addEventListener('click', closeModal);
    backdrop.addEventListener('click', function (e) {
      if (e.target === backdrop) closeModal();
    });
    imgWrap.addEventListener('click', function () {
      if (token) postEvent(apiBase, '/click', token);
      closeModal();
    });

    imgWrap.appendChild(img);
    imgWrap.appendChild(prBadge);
    card.appendChild(closeBtn);
    card.appendChild(imgWrap);
    card.appendChild(title);
    backdrop.appendChild(card);
    doc.body.appendChild(backdrop);
    doc.addEventListener('keydown', onKeyDown);
  }

  /**
   * 頻度上限内であれば広告を取得し、画像プリロード完了後にモーダルを表示します。
   * 通信エラー・配信対象なしの場合は何も表示せず静かに終了します（無音フェイルセーフ）。
   */
  async function showIfEligible(options) {
    try {
      var opts = options || {};
      var appId = opts.appId;
      var appKey = opts.appKey;
      if (!appId || !appKey) return false;

      var genre = opts.genre || 'other';
      var lang = opts.lang || 'ja';
      var maxPerHour = typeof opts.maxPerHour === 'number' ? opts.maxPerHour : 1;
      var maxPerDay = typeof opts.maxPerDay === 'number' ? opts.maxPerDay : 2;
      var testMode = Boolean(opts.testMode);
      var apiBase = (opts.apiBase || DEFAULT_API_BASE).replace(/\/$/, '');
      var timeoutMs = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : 3000;

      if (!testMode && !canShowNow(maxPerHour, maxPerDay)) {
        return false;
      }

      var platform = opts.platform || detectPlatform();
      var query =
        '?os=web' +
        '&platform=' + encodeURIComponent(platform) +
        '&appId=' + encodeURIComponent(appId) +
        '&appKey=' + encodeURIComponent(appKey) +
        '&genre=' + encodeURIComponent(genre) +
        '&lang=' + encodeURIComponent(lang) +
        (testMode ? '&testMode=true' : '');

      var res = await fetchWithTimeout(apiBase + '/ad' + query, { method: 'GET' }, timeoutMs);
      if (!res || res.status !== 200) return false;

      var data = await res.json();
      if (!data || !data.ad || !data.ad.imageUrl || !data.token) return false;

      await preloadImage(data.ad.imageUrl, timeoutMs);
      if (opts.canShow && !opts.canShow()) return false;
      renderModal(data.ad, data.token, apiBase);

      if (!testMode) markShown();
      postEvent(apiBase, '/impression', data.token);
      return true;
    } catch (_) {
      return false;
    }
  }

  var api = { showIfEligible: showIfEligible };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    global.AppBePortPromo = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
