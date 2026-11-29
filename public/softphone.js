// প্যানেলের ডান কোনার ফোন: এজেন্টের নিজের SIP নাম্বার দিয়ে ব্রাউজার থেকে কল দেওয়া ও ধরা (JsSIP, WebRTC)
(function () {
  'use strict';
  const root = document.getElementById('phone');
  if (!root) return;

  const BN = '০১২৩৪৫৬৭৮৯';
  const bn = (s) => String(s).replace(/\d/g, (d) => BN[d]);
  const $ = (sel) => root.querySelector(sel);
  const ICON = {
    phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    back: '<path d="M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zM18 9l-6 6M12 9l6 6"/>',
    mic: '<path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v4M8 23h8"/>',
    micOff: '<path d="m1 1 22 22M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"/><path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23M12 19v4M8 23h8"/>',
    pause: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
    play: '<path d="m6 3 14 9-14 9z"/>',
    grid: '<circle cx="5" cy="5" r="1.5"/><circle cx="12" cy="5" r="1.5"/><circle cx="19" cy="5" r="1.5"/><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/><circle cx="5" cy="19" r="1.5"/><circle cx="12" cy="19" r="1.5"/><circle cx="19" cy="19" r="1.5"/>',
    transfer: '<path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    minus: '<path d="M5 12h14"/>',
  };
  const ic = (n) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[n]}</svg>`;

  const KEYS = [
    ['1', ''], ['2', 'ABC'], ['3', 'DEF'],
    ['4', 'GHI'], ['5', 'JKL'], ['6', 'MNO'],
    ['7', 'PQRS'], ['8', 'TUV'], ['9', 'WXYZ'],
    ['*', ''], ['0', '+'], ['#', ''],
  ];

  root.innerHTML = `
<button type="button" class="ph-fab" aria-label="ফোন খুলুন">${ic('phone')}<span class="ph-dot"></span></button>
<section class="ph-panel" role="dialog" aria-label="ফোন" hidden>
  <header class="ph-head"><div><b>ফোন</b><small class="ph-state">চালু হচ্ছে…</small></div>
    <button type="button" class="ph-icon ph-min" aria-label="ছোট করুন">${ic('minus')}</button></header>
  <div class="ph-body">
    <div class="ph-view ph-dial">
      <div class="ph-display"><input type="tel" class="ph-number" placeholder="নাম্বার লিখুন" autocomplete="off" inputmode="tel"><button type="button" class="ph-icon ph-del" aria-label="মুছুন">${ic('back')}</button></div>
      <div class="ph-keys">${KEYS.map(([k, s]) => `<button type="button" class="ph-key" data-key="${k}"><b>${k}</b><small>${s}</small></button>`).join('')}</div>
      <div class="ph-actions"><button type="button" class="ph-call" aria-label="কল দিন">${ic('phone')}<span>কল দিন</span></button></div>
      <div class="ph-recent-wrap"><div class="ph-sub">${ic('clock')}সাম্প্রতিক কল</div><ul class="ph-recent"></ul></div>
    </div>
    <div class="ph-view ph-live" hidden>
      <div class="ph-peer"><div class="ph-avatar">${ic('phone')}</div><b class="ph-peer-num"></b><small class="ph-peer-name"></small><span class="ph-status"></span><span class="ph-timer">০০:০০</span></div>
      <div class="ph-incall">
        <button type="button" class="ph-tool" data-act="mute">${ic('mic')}<span>মিউট</span></button>
        <button type="button" class="ph-tool" data-act="hold">${ic('pause')}<span>হোল্ড</span></button>
        <button type="button" class="ph-tool" data-act="keypad">${ic('grid')}<span>কী-প্যাড</span></button>
        <button type="button" class="ph-tool" data-act="transfer">${ic('transfer')}<span>ট্রান্সফার</span></button>
      </div>
      <div class="ph-dtmf" hidden><div class="ph-dtmf-show"></div><div class="ph-keys small">${KEYS.map(([k]) => `<button type="button" class="ph-key" data-dtmf="${k}"><b>${k}</b></button>`).join('')}</div></div>
      <form class="ph-transfer" hidden><input type="tel" placeholder="কোন নাম্বারে পাঠাবেন" required><button class="ph-small-btn">পাঠান</button></form>
      <div class="ph-actions"><button type="button" class="ph-answer" hidden>${ic('phone')}<span>ধরুন</span></button><button type="button" class="ph-hangup">${ic('phone')}<span>কাটুন</span></button></div>
    </div>
    <div class="ph-msg" hidden></div>
  </div>
</section>
<audio class="ph-remote" autoplay></audio>
<div class="ph-toast" hidden></div>`;

  const fab = $('.ph-fab');
  const panel = $('.ph-panel');
  const numberInput = $('.ph-number');
  const stateEl = $('.ph-state');
  const dot = $('.ph-dot');
  const remoteAudio = root.querySelector('.ph-remote');

  let cfg = null;
  let ua = null;
  let session = null;
  let callId = null; // সার্ভারের call_log id
  let timer = null;
  let answeredAt = null;
  let muted = false;
  let held = false;
  let ringer = null;

  // ---------- সাধারণ ----------
  function open() {
    panel.hidden = false;
    root.classList.add('open');
    document.body.classList.add('phone-open');
    if (!session) setTimeout(() => numberInput.focus(), 30);
  }
  function close() {
    panel.hidden = true;
    root.classList.remove('open');
    document.body.classList.remove('phone-open');
  }
  fab.addEventListener('click', () => (panel.hidden ? open() : close()));
  $('.ph-min').addEventListener('click', close);

  function setState(text, kind) {
    stateEl.textContent = text;
    root.dataset.reg = kind;
    dot.className = `ph-dot ${kind}`;
  }

  function message(text) {
    const m = $('.ph-msg');
    m.innerHTML = text;
    m.hidden = !text;
  }

  function toast(text) {
    const t = root.querySelector('.ph-toast');
    t.textContent = text;
    t.hidden = false;
    clearTimeout(t._h);
    t._h = setTimeout(() => (t.hidden = true), 4000);
  }

  function clean(num) {
    return String(num || '').replace(/[^\d*#+]/g, '');
  }

  async function api(method, url, body) {
    try {
      const res = await fetch(url, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return res.ok ? res.json() : null;
    } catch (e) {
      return null;
    }
  }

  // ---------- রিং ----------
  function startRing() {
    stopRing();
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const beep = () => {
        [0, 0.4].forEach((t) => {
          const o = ctx.createOscillator();
          const g = ctx.createGain();
          o.frequency.value = 440;
          o.connect(g);
          g.connect(ctx.destination);
          g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
          g.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + t + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.35);
          o.start(ctx.currentTime + t);
          o.stop(ctx.currentTime + t + 0.36);
        });
      };
      beep();
      ringer = { ctx, h: setInterval(beep, 2500) };
    } catch (e) {
      ringer = null;
    }
  }
  function stopRing() {
    if (!ringer) return;
    clearInterval(ringer.h);
    try {
      ringer.ctx.close();
    } catch (e) {
      /* */
    }
    ringer = null;
  }

  // ---------- কলের ভিউ ----------
  function showLive(num, direction) {
    $('.ph-dial').hidden = true;
    $('.ph-live').hidden = false;
    $('.ph-peer-num').textContent = bn(num);
    $('.ph-peer-name').textContent = direction === 'in' ? 'কল আসছে' : 'কল যাচ্ছে';
    $('.ph-timer').textContent = '০০:০০';
    $('.ph-answer').hidden = direction !== 'in';
    $('.ph-incall').classList.add('disabled');
    $('.ph-dtmf').hidden = true;
    $('.ph-transfer').hidden = true;
    root.classList.add('in-call');
    open();
  }
  function showDial() {
    $('.ph-dial').hidden = false;
    $('.ph-live').hidden = true;
    root.classList.remove('in-call');
    muted = false;
    held = false;
    updateTools();
    loadRecent();
  }
  function status(text) {
    $('.ph-status').textContent = text;
  }
  function startTimer() {
    answeredAt = Date.now();
    clearInterval(timer);
    timer = setInterval(() => {
      const s = Math.floor((Date.now() - answeredAt) / 1000);
      const t = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
      $('.ph-timer').textContent = bn(t);
    }, 1000);
  }
  function updateTools() {
    const m = root.querySelector('[data-act=mute]');
    m.innerHTML = `${ic(muted ? 'micOff' : 'mic')}<span>${muted ? 'আনমিউট' : 'মিউট'}</span>`;
    m.classList.toggle('on', muted);
    const h = root.querySelector('[data-act=hold]');
    h.innerHTML = `${ic(held ? 'play' : 'pause')}<span>${held ? 'ফিরুন' : 'হোল্ড'}</span>`;
    h.classList.toggle('on', held);
  }

  // ---------- SIP ----------
  function iceServers() {
    return (cfg.stun || []).map((u) => ({ urls: u })).concat(cfg.turn && cfg.turn.urls ? [cfg.turn] : []);
  }

  function attachSession(s, direction, num) {
    session = s;
    callId = null;
    answeredAt = null;
    showLive(num, direction);
    status(direction === 'in' ? 'রিং হচ্ছে…' : 'সংযোগ হচ্ছে…');
    api('POST', '/api/calls', { direction, number: num }).then((r) => {
      if (r && r.id) {
        callId = r.id;
        if (answeredAt) api('PATCH', `/api/calls/${callId}`, { event: 'answered' });
      }
    });
    if (direction === 'in') startRing();

    s.on('peerconnection', (e) => hookAudio(e.peerconnection));
    if (s.connection) hookAudio(s.connection);
    s.on('progress', () => status('রিং হচ্ছে…'));
    s.on('accepted', () => {
      stopRing();
      status('কথা চলছে');
      $('.ph-peer-name').textContent = direction === 'in' ? 'আসা কল' : 'যাওয়া কল';
      $('.ph-answer').hidden = true;
      $('.ph-incall').classList.remove('disabled');
      startTimer();
      if (callId) api('PATCH', `/api/calls/${callId}`, { event: 'answered' });
    });
    s.on('hold', () => {
      held = true;
      updateTools();
      status('হোল্ডে');
    });
    s.on('unhold', () => {
      held = false;
      updateTools();
      status('কথা চলছে');
    });
    const finish = (kind) => (e) => {
      stopRing();
      clearInterval(timer);
      const cause = (e && e.cause) || '';
      const text = kind === 'ended' ? 'কল শেষ' : causeText(cause);
      status(text);
      const send = () => api('PATCH', `/api/calls/${callId}`, { event: 'ended', status: kind === 'ended' ? 'answered' : statusFor(cause, direction), cause });
      if (callId) send();
      else setTimeout(() => callId && send(), 1500);
      session = null;
      setTimeout(showDial, 1400);
    };
    s.on('ended', finish('ended'));
    s.on('failed', finish('failed'));
  }

  function hookAudio(pc) {
    if (!pc || pc._crmHooked) return;
    pc._crmHooked = true;
    pc.addEventListener('track', (e) => {
      if (e.streams && e.streams[0]) remoteAudio.srcObject = e.streams[0];
    });
  }

  function statusFor(cause, direction) {
    const C = window.JsSIP && JsSIP.C ? JsSIP.C.causes : {};
    if (cause === C.BUSY) return 'busy';
    if (cause === C.CANCELED) return direction === 'in' ? 'missed' : 'cancelled';
    if (cause === C.NO_ANSWER || cause === C.REQUEST_TIMEOUT) return direction === 'in' ? 'missed' : 'no_answer';
    if (cause === C.REJECTED) return direction === 'in' ? 'rejected' : 'busy';
    return 'failed';
  }

  function causeText(cause) {
    const C = window.JsSIP && JsSIP.C ? JsSIP.C.causes : {};
    const map = {
      [C.BUSY]: 'ব্যস্ত',
      [C.REJECTED]: 'কল কেটে দিয়েছে',
      [C.CANCELED]: 'কল বাতিল',
      [C.NO_ANSWER]: 'কেউ ধরেনি',
      [C.REQUEST_TIMEOUT]: 'কেউ ধরেনি',
      [C.UNAVAILABLE]: 'নাম্বার এখন পাওয়া যাচ্ছে না',
      [C.NOT_FOUND]: 'নাম্বার পাওয়া যায়নি',
      [C.ADDRESS_INCOMPLETE]: 'নাম্বার ঠিক নেই',
      [C.USER_DENIED_MEDIA_ACCESS]: 'মাইক্রোফোনের অনুমতি দেওয়া হয়নি',
      [C.CONNECTION_ERROR]: 'সার্ভারের সাথে সংযোগ নেই',
      [C.AUTHENTICATION_ERROR]: 'SIP পাসওয়ার্ড ভুল',
    };
    return map[cause] || `কল হয়নি${cause ? ` (${cause})` : ''}`;
  }

  function call(raw) {
    const num = clean(raw);
    if (!num) return toast('নাম্বার লিখুন');
    if (session) return toast('একটা কল চলছে — আগে সেটা শেষ করুন');
    if (!ua || !ua.isRegistered()) {
      open();
      return toast(cfg && cfg.ready ? 'ফোন এখনো সার্ভারের সাথে যুক্ত হয়নি' : 'আপনার SIP নাম্বার এখনো সেট করা নেই');
    }
    const target = `sip:${(cfg.prefix || '') + num}@${cfg.domain}`;
    try {
      const s = ua.call(target, { mediaConstraints: { audio: true, video: false }, pcConfig: { iceServers: iceServers() }, rtcOfferConstraints: { offerToReceiveAudio: true } });
      attachSession(s, 'out', num);
    } catch (e) {
      toast(`কল দেওয়া যায়নি: ${e.message || e}`);
    }
  }

  function start() {
    if (!window.JsSIP) return setState('ফোন লোড হয়নি', 'err');
    if (!cfg.ready) {
      setState('SIP সেট করা নেই', 'off');
      message(cfg.reason || 'অ্যাডমিন আপনার SIP নাম্বার সেট করে দিলে এখান থেকে কল দিতে পারবেন।');
      return;
    }
    message('');
    setState('সংযোগ হচ্ছে…', 'wait');
    try {
      const socket = new JsSIP.WebSocketInterface(cfg.wss);
      ua = new JsSIP.UA({
        sockets: [socket],
        uri: `sip:${cfg.user}@${cfg.domain}`,
        password: cfg.password,
        authorization_user: cfg.authId || cfg.user,
        display_name: cfg.displayName || undefined,
        register: true,
        register_expires: 300,
        session_timers: false,
        user_agent: 'CallCenterCRM',
      });
    } catch (e) {
      setState('সেটিংস ঠিক নেই', 'err');
      message(`SIP সেটিংসে সমস্যা: ${e.message || e}`);
      return;
    }
    cfg.password = null; // আর দরকার নেই, মেমোরিতে না রাখি
    ua.on('connecting', () => setState('সংযোগ হচ্ছে…', 'wait'));
    ua.on('connected', () => setState('সার্ভারে যুক্ত, রেজিস্টার হচ্ছে…', 'wait'));
    ua.on('disconnected', () => setState('সার্ভারের সাথে সংযোগ নেই', 'err'));
    ua.on('registered', () => {
      setState(`চালু · ${bn(cfg.user)}${cfg.line === 'mother' ? ' (মাদার নাম্বার)' : ''}`, 'on');
      message('');
    });
    ua.on('unregistered', () => setState('রেজিস্টার নেই', 'err'));
    ua.on('registrationFailed', (e) => {
      setState('রেজিস্টার হয়নি', 'err');
      message(causeText(e && e.cause));
    });
    ua.on('newRTCSession', (e) => {
      if (e.originator !== 'remote') return;
      if (session) {
        e.session.terminate({ status_code: 486, reason_phrase: 'Busy Here' });
        return;
      }
      const from = (e.request && e.request.from && e.request.from.uri && e.request.from.uri.user) || 'অজানা';
      attachSession(e.session, 'in', from);
    });
    ua.start();
  }

  // ---------- বোতাম ----------
  root.addEventListener('click', (e) => {
    const k = e.target.closest('[data-key]');
    if (k) {
      numberInput.value += k.dataset.key;
      numberInput.focus();
      return;
    }
    const d = e.target.closest('[data-dtmf]');
    if (d && session) {
      try {
        session.sendDTMF(d.dataset.dtmf);
        $('.ph-dtmf-show').textContent += d.dataset.dtmf;
      } catch (err) {
        toast('কী পাঠানো যায়নি');
      }
      return;
    }
    const t = e.target.closest('[data-act]');
    if (t && session && !$('.ph-incall').classList.contains('disabled')) {
      const act = t.dataset.act;
      if (act === 'mute') {
        muted = !muted;
        muted ? session.mute({ audio: true }) : session.unmute({ audio: true });
        updateTools();
      } else if (act === 'hold') {
        held ? session.unhold() : session.hold();
      } else if (act === 'keypad') {
        $('.ph-dtmf').hidden = !$('.ph-dtmf').hidden;
        $('.ph-transfer').hidden = true;
      } else if (act === 'transfer') {
        $('.ph-transfer').hidden = !$('.ph-transfer').hidden;
        $('.ph-dtmf').hidden = true;
        if (!$('.ph-transfer').hidden) $('.ph-transfer input').focus();
      }
    }
  });
  $('.ph-del').addEventListener('click', () => {
    numberInput.value = numberInput.value.slice(0, -1);
    numberInput.focus();
  });
  $('.ph-call').addEventListener('click', () => call(numberInput.value));
  numberInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') call(numberInput.value);
  });
  $('.ph-hangup').addEventListener('click', () => {
    if (!session) return showDial();
    try {
      session.terminate();
    } catch (err) {
      session = null;
      showDial();
    }
  });
  $('.ph-answer').addEventListener('click', () => {
    if (!session) return;
    stopRing();
    try {
      session.answer({ mediaConstraints: { audio: true, video: false }, pcConfig: { iceServers: iceServers() } });
    } catch (err) {
      toast(`কল ধরা যায়নি: ${err.message || err}`);
    }
  });
  $('.ph-transfer').addEventListener('submit', (e) => {
    e.preventDefault();
    const num = clean($('.ph-transfer input').value);
    if (!num || !session) return;
    try {
      session.refer(`sip:${(cfg.prefix || '') + num}@${cfg.domain}`);
      toast(`${bn(num)} এ পাঠানো হচ্ছে…`);
    } catch (err) {
      toast('ট্রান্সফার হয়নি');
    }
  });

  // পেজের যেকোনো জায়গায় data-call="নাম্বার" থাকলে ক্লিকে কল
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-call]');
    if (!el || root.contains(el)) return;
    e.preventDefault();
    numberInput.value = el.dataset.call;
    open();
    call(el.dataset.call);
  });

  // ---------- সাম্প্রতিক কল ----------
  const STATUS = { answered: 'কথা হয়েছে', missed: 'মিসড', no_answer: 'ধরেনি', busy: 'ব্যস্ত', cancelled: 'বাতিল', rejected: 'কেটে দিয়েছে', failed: 'হয়নি', calling: 'চলছে' };
  async function loadRecent() {
    const r = await api('GET', '/api/calls/recent');
    const ul = $('.ph-recent');
    if (!r || !r.calls || !r.calls.length) {
      ul.innerHTML = '<li class="ph-empty">এখনো কোনো কল নেই</li>';
      return;
    }
    ul.innerHTML = r.calls
      .map((c) => {
        const dur = c.duration ? ` · ${bn(Math.floor(c.duration / 60))}:${bn(String(c.duration % 60).padStart(2, '0'))}` : '';
        return `<li><button type="button" data-redial="${c.number.replace(/"/g, '')}"><span class="ph-dir ${c.direction}">${c.direction === 'in' ? '↙' : '↗'}</span><span><b>${bn(c.number)}</b><small>${STATUS[c.status] || c.status}${dur} · ${bn(c.started_at.slice(11, 16))}</small></span></button></li>`;
      })
      .join('');
  }
  $('.ph-recent').addEventListener('click', (e) => {
    const b = e.target.closest('[data-redial]');
    if (b) numberInput.value = b.dataset.redial;
  });

  window.CRMPhone = {
    busy: () => !!session,
    call: (n) => {
      numberInput.value = n;
      open();
      call(n);
    },
    toast,
    state: () => root.dataset.reg,
  };

  api('GET', '/api/softphone/config').then((c) => {
    cfg = c || { ready: false, reason: 'ফোনের সেটিংস পাওয়া যায়নি' };
    start();
    loadRecent();
  });
})();
