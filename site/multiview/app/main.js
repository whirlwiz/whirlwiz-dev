/* Multiview. Idea, spec and testing by whirlwiz. Built with Claude by Anthropic.
   Official embedded players only:
   - YouTube via www.youtube-nocookie.com/embed, muted/unmuted through the iframe API's postMessage protocol.
   - Twitch via Twitch's embed script (player.twitch.tv/js/embed/v1.js, Twitch.Player.setMuted), loaded only
     once a Twitch screen is added. If the script can't load, falls back to the plain player iframe.
   - Kick via player.kick.com (live channels only), muted/unmuted by reloading with the muted param.
   Every screen starts with sound; each has its own mute switch.
   The share link keeps the screens in the #hash only. It is read once on load and cleared before any player
   is created, and rebuilt only on "Copy share link". No storage, no cookies, nothing sent anywhere.
   No network requests outside this folder until a screen exists. */
(function () {
  'use strict';

  var MAX = 4;
  var YT_ORIGIN = 'https://www.youtube-nocookie.com';
  var TW_ORIGIN = 'https://player.twitch.tv';
  var TW_SCRIPT = 'https://player.twitch.tv/js/embed/v1.js';
  var KICK_ORIGIN = 'https://player.kick.com';
  var BLOCK_CHECK_MS = 2500;
  var OEMBED = 'https://www.youtube.com/oembed';
  var YT_BLOCK_CODES = [100, 101, 150, 152, 153];
  var SUPPORTED = 'Only YouTube, Twitch and Kick links are supported.';

  var TWITCH_RESERVED = ['directory', 'videos', 'settings', 'search', 'downloads', 'jobs', 'turbo', 'login',
    'signup', 'p', 'subscriptions', 'inventory', 'wallet', 'friends', 'messages', 'payments', 'drops',
    'prime', 'store', 'legal', 'privacy', 'team', 'clips', 'clip', 'collections', 'following', 'u'];
  var KICK_RESERVED = ['video', 'videos', 'clip', 'clips', 'categories', 'category', 'browse', 'following',
    'search', 'dashboard', 'subscriptions', 'settings', 'terms-of-service', 'privacy-policy', 'community-guidelines',
    'dmca-policy', 'copyright-policy', 'contact', 'about', 'careers', 'press', 'login', 'signup', 'help', 'live'];

  var TW_NAME = /^[a-z0-9_]{3,25}$/;
  var KICK_NAME = /^[a-z0-9_-]{3,25}$/;
  var YT_ID = /^[A-Za-z0-9_-]{11}$/;
  var YT_CHANNEL = /^UC[A-Za-z0-9_-]{22}$/;

  var app = document.getElementById('main');
  var form = document.getElementById('paste');
  var input = document.getElementById('url');
  var addBtn = form.querySelector('.paste-btn');
  var statusEl = document.getElementById('status');
  var grid = document.getElementById('grid');
  var keysHint = document.getElementById('keys');
  var shareBtn = document.getElementById('share');
  var shareOut = document.getElementById('shareUrl');
  var startBtn = document.getElementById('start');

  var screens = [];
  var nextId = 1;

  var ICON_SOUND = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/><path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  var ICON_MUTED = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/><path d="M16.5 9.5l5 5M21.5 9.5l-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  var ICON_X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';

  form.hidden = false;

  /* ---------- link parsing ---------- */

  function fail(msg) { return { error: msg }; }

  function parseLink(raw) {
    var text = (raw || '').trim();
    if (!text) return fail('Paste a link first.');
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = 'https://' + text;
    var u;
    try { u = new URL(text); } catch (e) { return fail('That doesn\u2019t look like a link. ' + SUPPORTED); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return fail(SUPPORTED);

    var host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
    var parts = u.pathname.split('/').filter(Boolean);

    if (host === 'youtube.com' || host === 'youtube-nocookie.com' || host === 'youtu.be') return parseYouTube(host, u, parts);
    if (host === 'twitch.tv' || host === 'player.twitch.tv' || host === 'clips.twitch.tv') return parseTwitch(host, u, parts);
    if (host === 'kick.com' || host === 'player.kick.com') return parseKick(host, u, parts);
    return fail(SUPPORTED);
  }

  function ytStart(u) {
    var t = u.searchParams.get('t') || u.searchParams.get('start');
    if (!t) return 0;
    if (/^\d+$/.test(t)) return parseInt(t, 10);
    var m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t);
    if (!m) return 0;
    return (parseInt(m[1] || 0, 10) * 3600) + (parseInt(m[2] || 0, 10) * 60) + parseInt(m[3] || 0, 10);
  }

  function ytChannelInfo(ch) {
    return { platform: 'youtube', kind: 'channel', key: 'yt:ch:' + ch, share: 'ytc:' + ch,
      name: 'YouTube', text: 'live', ytPath: 'live_stream', ytChannel: ch };
  }

  function parseYouTube(host, u, parts) {
    var id = null;
    if (host === 'youtu.be') id = parts[0];
    else if (parts[0] === 'watch') id = u.searchParams.get('v');
    else if (['live', 'shorts', 'embed', 'v', 'e'].indexOf(parts[0]) !== -1) id = parts[1];
    else if (parts[0] === 'channel' && YT_CHANNEL.test(parts[1] || '')) return ytChannelInfo(parts[1]);
    else if (parts[0] && parts[0].charAt(0) === '@') {
      return fail('Channel names can\u2019t be embedded. Open the live stream and paste its link (youtube.com/live/\u2026).');
    }
    if (id === 'live_stream' && YT_CHANNEL.test(u.searchParams.get('channel') || '')) {
      return ytChannelInfo(u.searchParams.get('channel'));
    }
    if (!id || !YT_ID.test(id)) return fail('That YouTube link has no video in it. Paste a video or live link.');
    var isLive = parts[0] === 'live';
    return { platform: 'youtube', kind: isLive ? 'live' : 'video', key: 'yt:' + id, share: 'yt:' + id,
      name: 'YouTube', text: isLive ? 'live' : 'video', ytId: id,
      ytPath: id, start: ytStart(u) };
  }

  function twitchVideo(n) {
    return { platform: 'twitch', kind: 'video', key: 'tw:v:' + n, share: 'twv:' + n,
      name: 'Twitch', text: 'video', twVideo: n };
  }

  function parseTwitch(host, u, parts) {
    if (host === 'clips.twitch.tv' || parts[1] === 'clip' || parts[0] === 'clip') {
      return fail('Twitch clips aren\u2019t supported yet. Paste a channel or video link.');
    }
    if (host === 'player.twitch.tv') {
      var pv = u.searchParams.get('video'), pc = u.searchParams.get('channel');
      if (pv) parts = ['videos', pv.replace(/^v/, '')];
      else if (pc) parts = [pc];
    }
    if (parts[0] === 'videos' && /^\d{1,12}$/.test(parts[1] || '')) return twitchVideo(parts[1]);
    if (parts[1] === 'v' && /^\d{1,12}$/.test(parts[2] || '')) return twitchVideo(parts[2]);
    var typed = parts[0] || '';
    var name = typed.toLowerCase();
    if (TW_NAME.test(name) && TWITCH_RESERVED.indexOf(name) === -1) {
      return { platform: 'twitch', kind: 'channel', key: 'tw:c:' + name, share: 'tw:' + name,
        name: 'Twitch', text: typed, twChannel: name };
    }
    return fail('That Twitch link has no channel or video in it.');
  }

  function parseKick(host, u, parts) {
    var typed = parts[0] || '';
    var name = typed.toLowerCase();
    if (parts.length > 1 || u.searchParams.has('clip') || name === 'video' || name === 'videos' ||
        name === 'clip' || name === 'clips') {
      return fail('Kick videos and clips aren\u2019t supported. Paste a live channel link (kick.com/name).');
    }
    if (KICK_NAME.test(name) && KICK_RESERVED.indexOf(name) === -1) {
      return { platform: 'kick', kind: 'channel', key: 'kk:' + name, share: 'kk:' + name,
        name: 'Kick', text: typed, kickChannel: name };
    }
    return fail('That Kick link has no channel in it. Paste a live channel link (kick.com/name).');
  }

  /* ---------- share link (#hash only) ---------- */

  // each token is checked against a strict pattern, then rebuilt as a normal link and parsed as one
  function tokenToInfo(tok) {
    var m = /^([a-z]{2,3}):(.+)$/.exec(tok);
    if (!m) return null;
    var kind = m[1], v = m[2], url = null;
    if (kind === 'yt' && YT_ID.test(v)) url = 'https://youtu.be/' + v;
    else if (kind === 'ytc' && YT_CHANNEL.test(v)) url = 'https://www.youtube.com/channel/' + v;
    else if (kind === 'tw' && TW_NAME.test(v)) url = 'https://www.twitch.tv/' + v;
    else if (kind === 'twv' && /^\d{1,12}$/.test(v)) url = 'https://www.twitch.tv/videos/' + v;
    else if (kind === 'kk' && KICK_NAME.test(v)) url = 'https://kick.com/' + v;
    if (!url) return null;
    var info = parseLink(url);
    return info.error ? null : info;
  }

  function readHash() {
    var raw = location.hash.replace(/^#/, '');
    if (!raw) return null;
    var text;
    try { text = decodeURIComponent(raw); } catch (e) { text = ''; }
    var tokens = text.length > 600 ? [] : text.split(',').filter(Boolean);
    var infos = [], bad = 0, extra = 0, seen = {};
    if (!tokens.length) bad = 1;
    tokens.forEach(function (tok) {
      var info = tokenToInfo(tok.trim());
      if (!info) { bad++; return; }
      if (seen[info.key]) return;
      seen[info.key] = true;
      if (infos.length >= MAX) { extra++; return; }
      infos.push(info);
    });
    return { infos: infos, bad: bad, extra: extra };
  }

  function shareHash() {
    return screens.map(function (s) { return s.info.share; }).join(',');
  }

  // Players must never see the share hash (Twitch's embed script sends location.href as its referrer),
  // so the hash is read once and removed from the address bar before any player is created.
  function clearHash() {
    if (!location.hash && location.href.indexOf('#') === -1) return;
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* ignore */ }
  }

  // built only when "Copy share link" is pressed; never written to the address bar
  function shareUrl() {
    return location.href.split('#')[0] + '#' + shareHash();
  }

  /* ---------- Twitch embed script (loaded on demand) ---------- */

  var twLoad = null;
  function loadTwitch() {
    if (twLoad) return twLoad;
    twLoad = new Promise(function (resolve, reject) {
      if (window.Twitch && window.Twitch.Player) { resolve(); return; }
      var sc = document.createElement('script');
      var done = false;
      var timer = setTimeout(function () { finish(false); }, 10000);
      function finish(ok) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (ok && window.Twitch && window.Twitch.Player) resolve(); else reject(new Error('twitch script'));
      }
      sc.src = TW_SCRIPT;
      sc.async = true;
      sc.addEventListener('load', function () { finish(true); });
      sc.addEventListener('error', function () { finish(false); });
      document.head.appendChild(sc);
    });
    return twLoad;
  }

  /* ---------- embed URLs (iframe players) ---------- */

  function embedSrc(info, muted) {
    if (info.platform === 'youtube') {
      var q = new URLSearchParams({
        autoplay: '1', mute: muted ? '1' : '0', playsinline: '1', rel: '0',
        enablejsapi: '1', origin: location.origin
      });
      if (info.ytChannel) q.set('channel', info.ytChannel);
      if (info.start) q.set('start', String(info.start));
      return YT_ORIGIN + '/embed/' + info.ytPath + '?' + q.toString();
    }
    if (info.platform === 'kick') {
      return KICK_ORIGIN + '/' + encodeURIComponent(info.kickChannel) +
        '?autoplay=true&muted=' + (muted ? 'true' : 'false') + '&allowfullscreen=true';
    }
    // Twitch fallback when the embed script is unavailable
    return TW_ORIGIN + '/?' + (info.twVideo ? 'video=v' + info.twVideo : 'channel=' + info.twChannel) +
      '&parent=' + encodeURIComponent(location.hostname) + '&autoplay=true&muted=' + (muted ? 'true' : 'false');
  }

  /* ---------- YouTube iframe API (postMessage, no extra script) ---------- */

  function ytPost(s, payload) {
    if (!s.iframe || !s.iframe.contentWindow) return;
    payload.id = s.id;
    payload.channel = 'widget';
    s.iframe.contentWindow.postMessage(JSON.stringify(payload), YT_ORIGIN);
  }

  function ytListen(s) {
    var tries = 0;
    clearInterval(s.ytTimer);
    s.ytReady = false;
    s.ytInfo = {};
    s.ytTimer = setInterval(function () {
      if (s.ytReady || ++tries > 40 || !s.el.isConnected) { clearInterval(s.ytTimer); return; }
      ytPost(s, { event: 'listening' });
    }, 250);
  }

  function ytApplyMute(s) {
    ytPost(s, { event: 'command', func: s.muted ? 'mute' : 'unMute', args: [] });
    if (!s.muted) ytPost(s, { event: 'command', func: 'playVideo', args: [] });
    scheduleYtBlockCheck(s);
  }

  // asked for sound but the player reports muted or not playing: the browser blocked it
  function scheduleYtBlockCheck(s) {
    clearTimeout(s.blockTimer);
    if (s.muted) { setBlocked(s, false); return; }
    s.blockTimer = setTimeout(function () {
      if (!s.el.isConnected || s.muted) return;
      // "Tap to unmute" only when the player is actually playing but held muted by the browser.
      // Unstarted, cued, ended or errored players get no overlay (YouTube shows its own play button or error).
      var info = s.ytInfo || {};
      var playing = info.playerState === 1 || info.playerState === 3;
      setBlocked(s, !s.ytError && playing && info.muted === true);
    }, BLOCK_CHECK_MS);
  }

  window.addEventListener('message', function (e) {
    if (e.origin !== YT_ORIGIN) return;
    var s = null;
    for (var i = 0; i < screens.length; i++) {
      if (screens[i].iframe && screens[i].iframe.contentWindow === e.source) { s = screens[i]; break; }
    }
    if (!s) return;
    var data;
    try { data = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch (err) { return; }
    if (!data || typeof data !== 'object') return;
    // the player itself reports videos it may not play here (embedding off, rights claims, etc.)
    if (data.event === 'onError') {
      s.ytError = true;
      clearTimeout(s.blockTimer);
      setBlocked(s, false);
      // blocked from other sites: our note with a link; any other error: YouTube's own message, no overlay
      if (YT_BLOCK_CODES.indexOf(Number(data.info)) !== -1) showEmbedBlocked(s);
      return;
    }
    if (data.info && typeof data.info === 'object') {
      for (var k in data.info) if (Object.prototype.hasOwnProperty.call(data.info, k)) s.ytInfo[k] = data.info[k];
      if (s.blocked && (s.ytInfo.muted === false || (s.ytInfo.playerState !== 1 && s.ytInfo.playerState !== 3))) setBlocked(s, false);
    }
    if (!s.ytReady && (data.event === 'onReady' || data.event === 'initialDelivery' || data.event === 'infoDelivery')) {
      s.ytReady = true;
      clearInterval(s.ytTimer);
      ytApplyMute(s);
    }
  });

  /* ---------- Twitch player ---------- */

  function twMount(s, frame) {
    var holder = document.createElement('div');
    holder.className = 'tw-holder';
    holder.id = 'tw-player-' + s.id;
    frame.insertBefore(holder, frame.firstChild);
    loadTwitch().then(function () {
      if (!s.el.isConnected) return;
      clearHash(); // belt and braces: location.href must hold no hash when a Twitch player is created
      var opts = { width: '100%', height: '100%', parent: [location.hostname], autoplay: true, muted: s.muted };
      if (s.info.twVideo) opts.video = 'v' + s.info.twVideo; else opts.channel = s.info.twChannel;
      var P = window.Twitch.Player;
      s.tw = new P(holder.id, opts);
      s.tw.addEventListener(P.READY, function () {
        s.twReady = true;
        s.iframe = holder.querySelector('iframe');
        if (s.iframe) s.iframe.title = 'Screen ' + (screens.indexOf(s) + 1) + ': ' + s.labelText;
        twApplyMute(s);
      });
      s.tw.addEventListener(P.PLAYBACK_BLOCKED, function () { if (!s.muted) setBlocked(s, true); });
      s.tw.addEventListener(P.PLAYING, function () {
        if (s.muted) return;
        var forcedMute = false;
        try { forcedMute = s.tw.getMuted(); } catch (e) { /* ignore */ }
        setBlocked(s, !!forcedMute);
      });
    }, function () {
      // embed script blocked or offline: plain player iframe, mute by reload
      if (!s.el.isConnected) return;
      s.twFallback = true;
      holder.remove();
      s.iframe = makeIframe(s);
      frame.insertBefore(s.iframe, frame.firstChild);
    });
  }

  function twApplyMute(s) {
    if (!s.tw || !s.twReady) return; // applied on READY
    try {
      s.tw.setMuted(s.muted);
      if (!s.muted && s.tw.isPaused()) s.tw.play();
    } catch (e) { /* ignore */ }
    if (s.muted) setBlocked(s, false);
  }

  /* ---------- screens ---------- */

  var sayTimer = null;
  function say(msg, isError) {
    clearTimeout(sayTimer);
    statusEl.textContent = '';
    statusEl.classList.toggle('is-error', !!isError);
    requestAnimationFrame(function () { statusEl.textContent = msg; });
    if (msg && !isError) sayTimer = setTimeout(function () { statusEl.textContent = ''; }, 4000);
  }

  function makeIframe(s) {
    var f = document.createElement('iframe');
    f.title = 'Screen ' + (screens.indexOf(s) + 1) + ': ' + s.labelText;
    f.src = embedSrc(s.info, s.muted);
    f.allow = 'autoplay; fullscreen; picture-in-picture; encrypted-media';
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    f.loading = 'eager';
    if (s.info.platform === 'youtube') f.addEventListener('load', function () { ytListen(s); });
    return f;
  }

  function buildScreen(s) {
    var li = document.createElement('li');
    var el = document.createElement('div');
    el.className = 'screen';
    el.setAttribute('role', 'group');

    var frame = document.createElement('div');
    frame.className = 'frame';

    var unblock = document.createElement('button');
    unblock.type = 'button';
    unblock.className = 'unblock';
    unblock.hidden = true;
    unblock.innerHTML = '<span class="unblock-label">' + ICON_MUTED + 'Tap to unmute</span>';
    unblock.addEventListener('click', function () {
      s.tapped = true;
      setBlocked(s, false);
      pushMute(s);
    });
    frame.appendChild(unblock);

    var bar = document.createElement('div');
    bar.className = 'bar';
    bar.innerHTML = '<span class="num" aria-hidden="true"></span><span class="label"></span>';
    s.labelEl = bar.querySelector('.label');
    renderLabel(s);

    var sw = document.createElement('button');
    sw.type = 'button';
    sw.className = 'chip';
    sw.setAttribute('role', 'switch');
    sw.addEventListener('click', function () { toggleMute(s.id); });
    bar.appendChild(sw);

    var rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'remove';
    rm.innerHTML = ICON_X;
    rm.addEventListener('click', function () { removeScreen(s.id); });
    bar.appendChild(rm);

    el.appendChild(frame);
    el.appendChild(bar);
    li.appendChild(el);
    s.el = el;
    s.li = li;
    s.sw = sw;
    s.rm = rm;
    s.unblock = unblock;

    if (s.info.ytId) lookupYouTube(s);
    if (s.info.platform === 'twitch') {
      twMount(s, frame);
    } else {
      s.iframe = makeIframe(s);
      frame.insertBefore(s.iframe, frame.firstChild);
    }
  }

  // label: platform in bold + text, always as text nodes (titles come from outside)
  // "title · channel" when known; otherwise "<channel> · Twitch", "YouTube video" and so on
  function renderLabel(s) {
    var i = s.info, title, sub = '', subIsPlatform = false;
    if (i.platform === 'youtube') {
      title = i.titled ? i.ytTitle : 'YouTube ' + i.text;
      sub = i.titled ? i.ytAuthor : '';
    } else if (i.text === 'video') {
      title = i.name + ' video';
    } else {
      title = i.text; sub = i.name; subIsPlatform = true;
    }
    // the title truncates with an ellipsis; the channel (or platform) after it is always shown in full
    s.labelEl.textContent = '';
    var t = document.createElement('span');
    t.className = 'label-title';
    t.textContent = title;
    s.labelEl.appendChild(t);
    if (sub) {
      var u = document.createElement('span');
      u.className = 'label-sub' + (subIsPlatform ? ' is-platform' : '');
      u.textContent = '\u00b7 ' + sub;
      s.labelEl.appendChild(u);
    }
    s.labelText = title + (sub ? ', ' + sub : '') + (i.titled ? ', YouTube' : '');
    s.labelEl.title = title + (sub ? ' \u00b7 ' + sub : '');
  }


  function clean(v) {
    return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
  }

  // YouTube's public oEmbed endpoint: no key, no cookies, no referrer, only the video id is sent
  function lookupYouTube(s) {
    var id = s.info.ytId;
    if (!id || !window.fetch) return;
    var url = OEMBED + '?url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id) + '&format=json';
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 8000) : null;
    fetch(url, { method: 'GET', mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer',
      cache: 'no-store', redirect: 'error', signal: ctrl ? ctrl.signal : undefined })
      .then(function (res) {
        if (res.status === 401 || res.status === 403) { showEmbedBlocked(s); return null; }
        return res.ok ? res.json() : null;
      })
      .then(function (data) {
        if (!data || !s.el.isConnected) return;
        var title = clean(data.title), author = clean(data.author_name);
        if (!title) return;
        s.info.text = author ? title + ' \u00b7 ' + author : title;
        s.info.ytTitle = title;
        s.info.ytAuthor = author;
        s.info.titled = true;
        renderLabel(s);
        refresh();
      })
      .catch(function () { /* keep the fallback label; the player is unaffected */ })
      .then(function () { if (timer) clearTimeout(timer); });
  }

  function showEmbedBlocked(s) {
    if (!s.el.isConnected || s.embedBlocked) return;
    s.embedBlocked = true;
    setBlocked(s, false);
    var note = document.createElement('div');
    note.className = 'embed-note';
    var p = document.createElement('p');
    p.textContent = 'The owner blocked this video from playing on other sites.';
    var a = document.createElement('a');
    a.className = 'embed-link';
    a.href = s.info.ytId
      ? 'https://www.youtube.com/watch?v=' + encodeURIComponent(s.info.ytId)
      : 'https://www.youtube.com/channel/' + encodeURIComponent(s.info.ytChannel) + '/live';
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = 'Open on YouTube';
    note.appendChild(p);
    note.appendChild(a);
    s.el.querySelector('.frame').appendChild(note);
    s.el.classList.add('is-embed-blocked');
  }

  function setBlocked(s, blocked) {
    if (s.embedBlocked || s.ytError) blocked = false;
    s.blocked = blocked;
    if (!s.unblock) return;
    s.unblock.hidden = !blocked;
    // after one tap, let clicks reach the player itself (its own unmute/play button)
    s.unblock.classList.toggle('is-passive', blocked && !!s.tapped);
    s.unblock.tabIndex = blocked && s.tapped ? -1 : 0;
    s.unblock.querySelector('.unblock-label').lastChild.textContent =
      s.tapped ? 'Tap the player to unmute' : 'Tap to unmute';
    s.el.classList.toggle('is-blocked', blocked);
  }

  function refresh() {
    var n = screens.length;
    app.classList.toggle('is-empty', n === 0);
    grid.setAttribute('data-count', String(n));
    keysHint.hidden = n === 0;
    shareBtn.hidden = n === 0;
    if (n === 0) { shareOut.hidden = true; hideStart(); }

    var full = n >= MAX;
    input.disabled = full;
    addBtn.disabled = full;
    input.placeholder = full ? 'Max four screens' : 'Paste a stream URL';

    screens.forEach(function (s, i) {
      var on = !s.muted;
      var num = i + 1;
      s.el.classList.toggle('is-live', on);
      s.el.setAttribute('aria-label', 'Screen ' + num + ', ' + s.labelText);
      s.el.querySelector('.num').textContent = String(num);
      s.sw.innerHTML = on ? ICON_SOUND : ICON_MUTED;
      s.sw.title = on ? 'Sound on' : 'Muted';
      s.sw.setAttribute('aria-checked', on ? 'true' : 'false');
      s.sw.setAttribute('aria-label', 'Sound, screen ' + num);
      s.rm.setAttribute('aria-label', 'Remove screen ' + num);
      s.unblock.setAttribute('aria-label', 'Unmute screen ' + num);
      if (s.iframe) s.iframe.title = 'Screen ' + num + ': ' + s.labelText;
    });

    var slot = grid.querySelector('.slot-li');
    if (n === 3 && !slot) {
      slot = document.createElement('li');
      slot.className = 'slot-li';
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'slot';
      b.innerHTML = '<span aria-hidden="true">+</span>Add a fourth';
      b.addEventListener('click', function () { input.focus(); });
      slot.appendChild(b);
      grid.appendChild(slot);
    } else if (n !== 3 && slot) {
      slot.remove();
    } else if (slot) {
      grid.appendChild(slot);
    }
  }

  // send the screen's current mute state to its player
  function pushMute(s) {
    if (s.info.platform === 'youtube') {
      if (s.ytReady) ytApplyMute(s);            // otherwise applied on ready
    } else if (s.info.platform === 'twitch' && !s.twFallback) {
      twApplyMute(s);                           // no reload, keeps position
    } else if (s.iframe) {
      s.iframe.src = embedSrc(s.info, s.muted); // Kick (and Twitch fallback): reload with mute param
    }
  }

  function applyMute(s, muted) {
    if (s.muted === muted) return;
    s.muted = muted;
    if (muted) setBlocked(s, false);
    pushMute(s);
  }

  function toggleMute(id) {
    var s = find(id);
    if (!s) return;
    s.tapped = false;
    applyMute(s, !s.muted);
    refresh();
    say('Screen ' + (screens.indexOf(s) + 1) + (s.muted ? ' muted.' : ' sound on.'));
  }

  function find(id) {
    for (var i = 0; i < screens.length; i++) if (screens[i].id === id) return screens[i];
    return null;
  }

  function addScreen(info, muted) {
    var s = { id: nextId++, info: info, muted: !!muted, ytReady: false, ytTimer: null, ytInfo: {},
      blocked: false, tapped: false, labelText: info.name + ' ' + info.text };
    screens.push(s);
    buildScreen(s);
    grid.appendChild(s.li);
    refresh();
    return s;
  }

  function removeScreen(id) {
    var s = find(id);
    if (!s) return;
    var idx = screens.indexOf(s);
    var hadFocus = s.el.contains(document.activeElement);
    clearInterval(s.ytTimer);
    clearTimeout(s.blockTimer);
    if (s.iframe) s.iframe.src = 'about:blank';
    s.li.remove();
    screens.splice(idx, 1);
    refresh();
    say('Screen removed.');
    if (hadFocus) {
      var next = screens[idx] || screens[idx - 1];
      (next ? next.sw : input).focus();
    }
  }

  function clearScreens() {
    screens.slice().forEach(function (s) {
      clearInterval(s.ytTimer);
      clearTimeout(s.blockTimer);
      s.li.remove();
    });
    screens = [];
  }

  /* ---------- "Start with sound" for opened share links ---------- */

  function hideStart() { startBtn.hidden = true; }

  startBtn.addEventListener('click', function () {
    hideStart();
    screens.forEach(function (s) { s.tapped = false; applyMute(s, false); });
    refresh();
    say('All screens have sound. Mute any screen.');
    if (screens[0]) screens[0].sw.focus();
  });

  function loadFromHash() {
    var res = readHash();
    clearHash();
    if (!res) return;
    clearScreens();
    // the browser needs a click before sound, so shared screens start muted behind "Start with sound"
    res.infos.forEach(function (info) { addScreen(info, true); });
    refresh();
    var msgs = [];
    if (res.bad) msgs.push(res.infos.length
      ? 'Part of this share link couldn\u2019t be read, so ' + res.bad + (res.bad === 1 ? ' item was' : ' items were') + ' skipped.'
      : 'This share link has no screens Multiview can play.');
    if (res.extra) msgs.push('Only the first four screens were loaded.');
    if (res.infos.length) {
      startBtn.hidden = false;
      startBtn.focus({ preventScroll: true });
      if (!msgs.length) msgs.push('Shared screens loaded. Press Start with sound.');
    }
    say(msgs.join(' '), !!(res.bad || res.extra));
  }

  /* ---------- events ---------- */

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (screens.length >= MAX) { say('Four screens is the max. Remove one first.', true); return; }
    var info = parseLink(input.value);
    if (info.error) { say(info.error, true); input.focus(); return; }
    if ((info.platform === 'twitch' || info.platform === 'kick') && (!location.hostname || location.protocol === 'file:')) {
      say('This player only works on a web address. Run it with python -m http.server and open localhost.', true);
      return;
    }
    for (var i = 0; i < screens.length; i++) {
      if (screens[i].info.key === info.key) { say('That one is already on screen ' + (i + 1) + '.', true); return; }
    }
    hideStart();
    // adding a link is a user action, so browsers normally allow sound straight away
    var s = addScreen(info, false);
    input.value = '';
    say('Added screen ' + screens.length + ' with sound. ' +
      (screens.length < MAX ? 'Paste another, or mute any screen.' : 'All four screens are in use.'));
    if (screens.length < MAX) input.focus();
    else s.sw.focus();
  });

  input.addEventListener('input', function () {
    if (statusEl.classList.contains('is-error')) say('');
  });

  shareBtn.addEventListener('click', function () {
    var url = shareUrl();
    function fallback() {
      shareOut.hidden = false;
      shareOut.value = url;
      shareOut.focus();
      shareOut.select();
      say('Copy the link from the box.');
    }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(url).then(function () {
        shareOut.hidden = true;
        shareOut.value = '';
        say('Share link copied. The screens are in the link itself; nothing is stored or sent.');
      }, fallback);
    } else {
      fallback();
    }
  });

  // a different share link pasted into this tab's address bar
  window.addEventListener('hashchange', function () {
    if (location.hash.replace(/^#/, '')) loadFromHash(); // reads the hash, clears it, then rebuilds
    else clearHash();
  });

  // 1-4 mutes or unmutes that screen only (when not typing)
  document.addEventListener('keydown', function (e) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    var t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (/^[1-4]$/.test(e.key)) {
      var s = screens[parseInt(e.key, 10) - 1];
      if (s) { e.preventDefault(); toggleMute(s.id); }
    }
  });

  loadFromHash();
})();
