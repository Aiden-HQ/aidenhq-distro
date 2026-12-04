(function () {
  'use strict';
  var root = document.documentElement;
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* Theme toggle: the system setting drives by default; the button overrides it. */
  var themeBtn = document.querySelector('.theme-btn');
  if (themeBtn) themeBtn.addEventListener('click', function () {
    var dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    try { localStorage.setItem('ahq-theme', root.dataset.theme); } catch (e) {}
  });

  /* Nav: border once scrolled, grouped dropdowns, the phone menu, and the current page marked. */
  var nav = document.querySelector('.nav');
  var onScroll = function () { nav.classList.toggle('scrolled', window.scrollY > 8); };
  window.addEventListener('scroll', onScroll, { passive: true }); onScroll();
  var groups = document.querySelectorAll('.grp');
  function closeGroups(except) {
    groups.forEach(function (g) { if (g !== except) { g.classList.remove('open'); g.querySelector('.grp-btn').setAttribute('aria-expanded', 'false'); } });
  }
  groups.forEach(function (g) {
    var b = g.querySelector('.grp-btn');
    b.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = !g.classList.contains('open');
      closeGroups(g); g.classList.toggle('open', open); b.setAttribute('aria-expanded', String(open));
    });
  });
  document.addEventListener('click', function (e) { if (!e.target.closest('.grp')) closeGroups(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { closeGroups(); nav.classList.remove('menu-open'); if (burger) burger.setAttribute('aria-expanded', 'false'); }
  });
  var burger = document.querySelector('.burger');
  if (burger) burger.addEventListener('click', function () {
    var open = nav.classList.toggle('menu-open');
    burger.setAttribute('aria-expanded', String(open));
    burger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  });
  document.querySelectorAll('.menu-bar a').forEach(function (a) {
    a.addEventListener('click', function () {
      closeGroups(); nav.classList.remove('menu-open');
      if (burger) { burger.setAttribute('aria-expanded', 'false'); burger.setAttribute('aria-label', 'Open menu'); }
    });
  });
  var here = location.pathname.replace(/index\.html$/, '');
  document.querySelectorAll('.menu-bar .drop a').forEach(function (a) {
    var u = new URL(a.href, location.href);
    if (u.origin === location.origin && !u.hash && u.pathname === here) {
      a.setAttribute('aria-current', 'page'); a.closest('.grp').classList.add('cur');
    }
  });

  /* Copy buttons */
  document.querySelectorAll('.copy').forEach(function (b) {
    b.addEventListener('click', function () {
      var text = b.getAttribute('data-copy');
      var done = function () {
        var label = b.querySelector('.copy-label');
        b.classList.add('done'); if (label) label.textContent = 'Copied';
        b.setAttribute('aria-label', 'Copied');
        setTimeout(function () { b.classList.remove('done'); if (label) label.textContent = 'Copy'; b.setAttribute('aria-label', 'Copy'); }, 1800);
      };
      if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, done); else done();
    });
  });

  /* Copy prompt for your agent: a one-line instruction that points the agent at /prompt.md. */
  document.querySelectorAll('[data-prompt]').forEach(function (b) {
    var label = b.querySelector('.agent-label');
    b.addEventListener('click', function () {
      var done = function () {
        b.classList.add('done'); label.textContent = 'Copied, paste it into your agent';
        setTimeout(function () { b.classList.remove('done'); label.textContent = 'Copy prompt for your agent'; }, 2600);
      };
      if (navigator.clipboard) navigator.clipboard.writeText(b.getAttribute('data-prompt')).then(done, done); else done();
    });
  });

  /* Scroll reveals */
  var reveals = document.querySelectorAll('.reveal');
  if (reduce || !('IntersectionObserver' in window)) {
    reveals.forEach(function (el) { el.classList.add('in'); });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    reveals.forEach(function (el) { io.observe(el); });
    var atEnd = function () {
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 60) {
        reveals.forEach(function (el) { el.classList.add('in'); });
        window.removeEventListener('scroll', atEnd);
      }
    };
    window.addEventListener('scroll', atEnd, { passive: true });
  }

  /* A wait that only counts down while the element is on screen and the tab is visible. */
  function waiter(el) {
    var visible = { v: false };
    if ('IntersectionObserver' in window) new IntersectionObserver(function (e) { visible.v = e[0].isIntersecting; }).observe(el);
    else visible.v = true;
    return function (ms) {
      return new Promise(function (res) {
        var left = ms, last = performance.now();
        (function tick(now) {
          if (!document.hidden && visible.v && !el.hasAttribute('data-paused')) left -= (now - last);
          last = now;
          if (left <= 0) res(); else requestAnimationFrame(tick);
        })(last);
      });
    };
  }

  /* Scenes: data-steps lists the wait before each step; the last number is how long the final frame holds.
     Each step adds class sN (cumulative); reduced motion shows the final frame only. */
  document.querySelectorAll('.sc[data-steps]').forEach(function (sc) {
    var steps = sc.getAttribute('data-steps').split(',').map(Number);
    var n = steps.length - 1;
    function set(k) { for (var i = 1; i <= n; i++) sc.classList.toggle('s' + i, i <= k); }
    if (reduce) { set(n); return; }
    var wait = waiter(sc);
    (async function loop() {
      for (;;) {
        set(0);
        for (var i = 1; i <= n; i++) { await wait(steps[i - 1]); set(i); }
        await wait(steps[n]);
        sc.classList.add('resetting'); await wait(450); set(0); sc.classList.remove('resetting');
      }
    })();
  });

  /* Home scenes (Aiden's morning, the Agent Architect). Each scene's markup is its finished frame: reduced motion, no
     IntersectionObserver and no JS all show it as is. Otherwise a scene resets, then plays a loop on its own clock that
     only advances while it is on screen, the tab is visible and Pause is off, so it resumes where it left off. */
  function homeScene(frame, body, onTick) {
    var btn = frame.querySelector('.hs-pause');
    var api = { time: 0 }, tweens = [];
    if (reduce || !('IntersectionObserver' in window)) {
      if (btn) btn.hidden = true;
      frame.classList.add('hs-ready');
      return null;
    }
    var inView = false, paused = false, started = false, waiters = [], last = 0, raf = 0;
    function running() { return inView && !paused && !document.hidden; }
    function sync() {
      frame.toggleAttribute('data-idle', !running());
      if (running() && !raf) { last = performance.now(); raf = requestAnimationFrame(tick); }
    }
    function tick(now) {
      raf = 0;
      if (!running()) return;
      var dt = Math.min(now - last, 100); last = now; api.time += dt;
      var due = [];
      waiters = waiters.filter(function (w) { w.left -= dt; if (w.left > 0) return true; due.push(w.res); return false; });
      tweens = tweens.filter(function (t) { t.t += dt; t.f(Math.min(1, t.t / t.ms)); return t.t < t.ms; });
      if (onTick) onTick(api.time);
      due.forEach(function (r) { r(); });
      raf = requestAnimationFrame(tick);
    }
    api.later = function (ms, fn) { waiters.push({ left: ms, res: fn }); };
    api.tween = function (ms, f) { tweens.push({ t: 0, ms: ms, f: f }); };
    api.wait = function (ms) { return new Promise(function (res) { waiters.push({ left: ms, res: res }); }); };
    if (btn) btn.addEventListener('click', function () {
      paused = !paused; btn.setAttribute('aria-pressed', String(paused)); btn.textContent = paused ? 'Play' : 'Pause'; sync();
    });
    document.addEventListener('visibilitychange', sync);
    new IntersectionObserver(function (e) {
      inView = e[0].isIntersecting;
      if (inView && !started) {
        started = true;
        body.reset();
        frame.classList.add('hs-ready');
        (async function loop() { for (;;) { await body.play(api.wait); await api.wait(1200); body.reset(); } })();
      }
      sync();
    }, { threshold: 0.2 }).observe(frame);
    return api;
  }
  function textOf(id, t) { document.getElementById(id).textContent = t; }
  function countTo(scene, el, to, ms) {
    var from = +el.textContent || 0, token = el._count = {};
    scene.tween(ms, function (p) { if (el._count === token) el.textContent = Math.round(from + (to - from) * p); });
  }

  /* Hero: Aiden's morning. Light trails run on a canvas; their ends are re-measured every frame, so a resize keeps them true. */
  (function () {
    var frame = document.getElementById('day');
    if (!frame) return;
    if (!window.ResizeObserver || !document.getElementById('hm-fx').getContext) { frame.classList.add('hs-ready'); var pb = frame.querySelector('.hs-pause'); if (pb) pb.hidden = true; return; }
    var $ = function (id) { return document.getElementById(id); };
    var stage = $('hm-stage'), cv = $('hm-fx'), cx = cv.getContext('2d'), dots = $('hm-dots').children;
    var comets = [], dpr = 1, filled = 0, kept = 0, seen = 0, scene;
    var F = 0.62, SLOW = 0.8; /* wait scale: the first two messages stay slower so they can be read */
    function css(v) { return getComputedStyle(document.documentElement).getPropertyValue(v).trim(); }
    function pt(el, side) {
      var s = stage.getBoundingClientRect(), r = el.getBoundingClientRect();
      return { x: (side === 'l' ? r.left : side === 'r' ? r.right : r.left + r.width / 2) - s.left, y: r.top + r.height / 2 - s.top };
    }
    function bez(c, t) { var u = 1 - t; return { x: u * u * c.a.x + 2 * u * t * c.c.x + t * t * c.b.x, y: u * u * c.a.y + 2 * u * t * c.c.y + t * t * c.b.y }; }
    function draw(now) {
      cx.setTransform(dpr, 0, 0, dpr, 0, 0); cx.clearRect(0, 0, cv.width, cv.height); cx.lineCap = 'round';
      comets = comets.filter(function (c) {
        var a = pt(c.from[0], c.from[1]), b = pt(c.to[0], c.to[1]);
        var dx = b.x - a.x, dy = b.y - a.y, k = { a: a, b: b, c: { x: (a.x + b.x) / 2 - dy * c.bend, y: (a.y + b.y) / 2 + dx * c.bend } };
        var p = (now - c.t0) / c.dur, e = p < 1 ? 1 - Math.pow(1 - p, 2.2) : 1, fade = p < 1 ? 1 : Math.max(0, 1 - (p - 1) * 4);
        for (var i = 0; i < 24; i++) {
          var t1 = Math.max(0, e - i * 0.013), t2 = Math.max(0, e - (i + 1) * 0.013); if (t1 <= 0) break;
          var p1 = bez(k, t1), p2 = bez(k, t2);
          cx.strokeStyle = c.color; cx.globalAlpha = (1 - i / 24) * 0.85 * fade; cx.lineWidth = 3.4 * (1 - i / 28);
          cx.beginPath(); cx.moveTo(p1.x, p1.y); cx.lineTo(p2.x, p2.y); cx.stroke();
        }
        var h = bez(k, e); cx.globalAlpha = fade; cx.fillStyle = c.color; cx.beginPath(); cx.arc(h.x, h.y, 4.5, 0, 7); cx.fill();
        cx.globalAlpha = fade * 0.25; cx.beginPath(); cx.arc(h.x, h.y, 11, 0, 7); cx.fill(); cx.globalAlpha = 1;
        if (p >= 1 && c.res) { c.res(); c.res = null; }
        return p < 1.25;
      });
    }
    function size() {
      dpr = window.devicePixelRatio || 1; cv.width = Math.round(stage.clientWidth * dpr); cv.height = Math.round(stage.clientHeight * dpr);
      draw(scene ? scene.time : 0);
    }
    new ResizeObserver(size).observe(stage); size();
    function comet(from, to, color, dur, bend) {
      return new Promise(function (res) { comets.push({ from: from, to: to, color: css(color), t0: scene.time, dur: dur, bend: bend, res: res }); });
    }

    var ICON = { slack: ['hs-slack', '#'], mail: ['hs-mail', '@'], meet: ['hs-meet', 'M'], gh: ['hs-gh', 'GH'] };
    /* [source, who, where, text, needs you?, verdict, why, [need title, note]] */
    var MSGS = [
      ['slack', 'Dana', 'Slack', 'Can you sign off the Q3 budget by Friday?', 1, 'Needs you', 'only you can decide this, due Friday.', ['Sign off the Q3 budget', 'Dana · due Friday']],
      ['slack', '#eng-alerts', 'Slack', 'Deploy 4812 to staging succeeded', 0, 'Handled', 'a bot alert, nothing to do.'],
      ['meet', 'Product review', 'Meeting', 'Action: you’ll send the pricing doc to Jordan.', 1, 'Your action', 'you said it in the meeting, so I track it.', ['Send Jordan the pricing doc', 'From the product review']],
      ['gh', 'Priya', 'GitHub', 'Merged #214: fix the login timeout', 0, 'Checked', 'she said it shipped; I confirmed it.'],
      ['mail', 'Jordan, Acme', 'Email', 'Following up on the contract redline', 1, 'Needs you', 'I drafted a reply for you.', ['Reply on the contract', 'Draft ready to send']],
      ['mail', 'Acme Weekly', 'Email', 'Your November newsletter is here', 0, 'Handled', 'filed for later.'],
      ['slack', 'Lee', 'Slack', 'I’ll get you the hiring numbers tomorrow', 1, 'A promise', 'I’ll chase Lee if it slips.', ['Hiring numbers from Lee', 'Chased · due today']]
    ];
    var ACTIONS = [['Moved your 1:1 with Sam to Thursday', 'Calendar'], ['Confirmed Priya’s fix shipped', 'GitHub #214'], ['Chased Lee for the hiring numbers', 'Slack, signed as Aiden'], ['Drafted your reply to Jordan', 'Email, waiting for your tap']];
    function status(b, s) { textOf('hm-stb', b); textOf('hm-sts', s); }
    function slots(ul, n) { ul.innerHTML = new Array(n + 1).join('<li><i></i><div class="tx"><b></b><span></span></div></li>'); }
    function fill(n) {
      for (var k = 0; k < n && filled < dots.length; k++, filled++) (function (d, k) {
        scene.later(k * 12 + 1, function () { d.classList.add('on', 'pop'); scene.later(300, function () { d.classList.remove('pop'); }); });
      })(dots[filled], k);
      countTo(scene, $('hm-count'), filled, 500);
    }
    function setSlot(li, t, s) { li.querySelector('b').textContent = t; li.querySelector('span').textContent = s; li.classList.add('on'); }
    function clearNow() {
      $('hm-in').classList.add('swap'); $('hm-verdict').className = 'hm-verdict'; $('hm-why').className = 'hm-why'; $('hm-now').className = 'hm-now';
    }
    function reset() {
      filled = 0; seen = 0; kept = 0; comets = [];
      [].forEach.call(dots, function (d) { d.className = ''; });
      textOf('hm-count', '0'); textOf('hm-seen', '0'); textOf('hm-clock', '06:00'); textOf('hm-need-n', '0 of 4');
      slots($('hm-need'), 4); slots($('hm-done'), 4); clearNow();
      $('hm-more').classList.remove('on'); textOf('hm-more-b', '+190 more');
      $('hm-scrim').classList.remove('on'); $('hm-brief').classList.remove('on');
      status('Reading everything for you', 'Slack, email, meetings, GitHub');
      draw(0);
    }
    function wait(ms, slow) { return scene.wait(ms * (slow ? SLOW : F)); }
    async function handle(m, i, slow) {
      seen += slow ? 3 : 11; countTo(scene, $('hm-seen'), seen, 400); textOf('hm-clock', '06:' + String(6 + i * 6).padStart(2, '0'));
      clearNow(); await wait(250, slow);
      $('hm-i').className = 'hs-ic ' + ICON[m[0]][0]; $('hm-i').textContent = ICON[m[0]][1];
      textOf('hm-who', m[1]); textOf('hm-where', '· ' + m[2]); textOf('hm-txt', m[3]); textOf('hm-why', m[6]); textOf('hm-verdict', m[5]);
      $('hm-in').classList.remove('swap'); status('Reading', m[2] + ' · ' + m[1]);
      await wait(slow ? 1100 : 450, slow);
      await comet([$('hm-now'), 'r'], [$('hm-core'), 'c'], '--brand', (slow ? 900 : 650) * (slow ? SLOW : F), -0.15);
      $('hm-core').classList.add('gulp'); scene.later(250, function () { $('hm-core').classList.remove('gulp'); });
      $('hm-verdict').classList.add('on', m[4] ? 'keep' : 'noise'); if (m[4]) $('hm-now').classList.add('keep'); $('hm-why').classList.add('on');
      status(m[4] ? 'This one needs you' : 'Handled, you can skip it', m[6].charAt(0).toUpperCase() + m[6].slice(1));
      await wait(slow ? 1500 : 800, slow);
      if (m[4]) {
        var li = $('hm-need').children[kept++];
        await comet([$('hm-core'), 'r'], [li, 'l'], '--pink', (slow ? 900 : 700) * (slow ? SLOW : F), 0.18);
        setSlot(li, m[7][0], m[7][1]); textOf('hm-need-n', kept + ' of 4');
      } else {
        await comet([$('hm-now'), 'c'], [dots[Math.min(209, filled + 4)], 'c'], '--teal', 600 * (slow ? SLOW : F), 0.25); fill(slow ? 5 : 12);
      }
      await wait(slow ? 500 : 250, slow);
    }
    async function play() {
      await wait(700);
      for (var i = 0; i < MSGS.length; i++) await handle(MSGS[i], i, i < 2);
      clearNow(); $('hm-more').classList.add('on'); status('Sorting the rest', 'all handled, none need you'); textOf('hm-clock', '06:52');
      for (var k = 0; k < 8; k++) {
        comet([$('hm-now'), 'r'], [$('hm-core'), 'c'], '--brand', 440, -0.1 - k * 0.04); seen += 19; countTo(scene, $('hm-seen'), seen, 300); await wait(120);
      }
      fill(210 - filled); countTo(scene, $('hm-seen'), 214, 500); await wait(1500);
      textOf('hm-more-b', 'All caught up'); textOf('hm-more-s', 'Nothing new since 06:52');
      status('Doing what it can for you', 'no tap needed'); textOf('hm-clock', '07:10');
      for (k = 0; k < ACTIONS.length; k++) {
        var li = $('hm-done').children[k];
        await comet([$('hm-core'), 'r'], [li, 'l'], '--teal', 560, 0.18); setSlot(li, ACTIONS[k][0], ACTIONS[k][1]); await wait(500);
      }
      textOf('hm-clock', '07:30'); status('Your brief is ready', '4 need you, 210 handled'); await wait(900);
      $('hm-scrim').classList.add('on'); $('hm-brief').classList.add('on'); await wait(6500);
    }
    scene = homeScene(frame, { reset: reset, play: play }, draw);
  })();

  /* Agent Architect: one sentence becomes a blueprint, a trial and a new teammate around Aiden. */
  (function () {
    var frame = document.getElementById('architect');
    if (!frame) return;
    var $ = function (id) { return document.getElementById(id); };
    var scene, F = 0.65, SENTENCE = 'I need an agent that watches #support and drafts replies to billing questions.';
    var rows = frame.querySelectorAll('.ha-row'), mate = frame.querySelector('.ha-mate.new'), line = frame.querySelector('.ha-newline');
    var onEls = function () { return frame.querySelectorAll('.ha-bp.on, .ha-row.on, .ha-chip.on, .ha-hand.on'); };
    function wait(ms) { return scene.wait(ms * F); }
    function reset() {
      [].forEach.call(onEls(), function (e) { e.classList.remove('on'); });
      mate.classList.remove('on'); line.classList.remove('on');
      $('ha-typed').innerHTML = '<span class="ha-cur"></span>';
      $('ha-trial').innerHTML = new Array(13).join('<i></i>'); textOf('ha-score', '0 / 12');
    }
    async function play() {
      await wait(800);
      for (var k = 3; k <= SENTENCE.length + 2; k += 2) { $('ha-typed').innerHTML = SENTENCE.slice(0, k) + '<span class="ha-cur"></span>'; await wait(45); }
      $('ha-typed').textContent = SENTENCE;
      await wait(1000); $('ha-bp').classList.add('on'); await wait(700);
      for (var r = 0; r < 4; r++) {
        rows[r].classList.add('on');
        [].forEach.call(rows[r].querySelectorAll('.ha-chip'), function (c, i) { scene.later(150 * i + 1, function () { c.classList.add('on'); }); });
        await wait(1100);
      }
      rows[4].classList.add('on'); await wait(500);
      for (var t = 0; t < 12; t++) { $('ha-trial').children[t].className = t === 7 ? 'no' : 'ok'; textOf('ha-score', (t + 1 - (t >= 7 ? 1 : 0)) + ' / 12 kept'); await wait(260); }
      await wait(600); textOf('ha-score', '11 / 12 kept · passed'); await wait(1400);
      mate.classList.add('on'); line.classList.add('on');
      await wait(1800); $('ha-hand').classList.add('on'); await wait(7000);
    }
    scene = homeScene(frame, { reset: reset, play: play });
  })();
})();

/* Modules marketplace: filter by search and category tab, and open a module's detail dialog. */
(function () {
  'use strict';
  var q = document.getElementById('mk-q');
  var dlg = document.getElementById('mk-dlg');
  if (!q || !dlg) return;
  var cards = document.querySelectorAll('.mg .mc');
  var groups = document.querySelectorAll('.mg');
  var tabs = document.querySelectorAll('.mt');
  var featured = document.getElementById('mk-featured');
  var empty = document.getElementById('mk-empty');
  var cat = 'all';
  function apply() {
    var term = q.value.trim().toLowerCase();
    var shown = 0;
    cards.forEach(function (c) {
      var ok = (cat === 'all' || c.dataset.cat === cat) && (!term || c.dataset.q.indexOf(term) !== -1);
      c.hidden = !ok; if (ok) shown++;
    });
    groups.forEach(function (g) { g.hidden = !g.querySelector('.mc:not([hidden])'); });
    featured.hidden = cat !== 'all' || !!term;
    empty.textContent = shown ? '' : 'No module matches. Try a tool name such as Slack, or an agent such as Engineer.';
  }
  tabs.forEach(function (t) {
    t.addEventListener('click', function (e) {
      e.preventDefault();
      cat = t.dataset.cat;
      tabs.forEach(function (x) { var on = x === t; x.classList.toggle('on', on); if (on) x.setAttribute('aria-current', 'true'); else x.removeAttribute('aria-current'); });
      apply();
    });
  });
  q.addEventListener('input', apply);
  var body = document.getElementById('mk-dlg-b');
  document.querySelectorAll('.mc').forEach(function (c) {
    c.querySelector('.mc-btn').addEventListener('click', function () {
      body.innerHTML = '<span class="pi"><svg viewBox="0 0 24 24" aria-hidden="true">' + c.querySelector('.pi svg').innerHTML + '</svg></span><h3 id="mk-dlg-t">' + c.querySelector('h3').innerHTML + '</h3>' + c.querySelector('.mc-more').innerHTML;
      dlg.style.setProperty('--c', getComputedStyle(c).getPropertyValue('--c'));
      dlg.showModal();
    });
  });
  dlg.addEventListener('click', function (e) { if (e.target === dlg || e.target.closest('.mk-x')) dlg.close(); });
})();
