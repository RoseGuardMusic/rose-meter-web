(() => {
  'use strict';
  const { BANDS, valid, minus, matchOffset, curve, curveHz, loudest } = RoseMeter;
  const $ = s => document.querySelector(s);
  const SIDES = ['you', 'ref'], other = side => (side === 'you' ? 'ref' : 'you');
  // per side: { name, pcm: { l, r, rate, lossy }, seconds, whole (numbers for the whole song), section: [from, to] or null, data (the numbers shown),
  // view: [from, to] visible in its strip, sum: running energy for drawing it, top: its loudest moment }
  const songs = { you: null, ref: null };
  const jobs = { you: 0, ref: 0 }; // newest load or measurement per side, so a slow old one can't overwrite it
  const busy = { you: false, ref: false };
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const clock = t => { const s = Math.round(t); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const exact = t => { const d = Math.round(t * 10); return `${Math.floor(d / 600)}:${(d % 600 / 10).toFixed(1).padStart(4, '0')}`; };
  const span = sec => `${exact(sec[0])}–${exact(sec[1])}`;
  const MIN = 3, LOUD = 30; // seconds: the shortest section (short-term loudness needs 3 s), and the loudest-part button

  // ---- loading and measuring ----
  const workerUrl = URL.createObjectURL(new Blob([`const RM = (${RoseMeterFactory.toString()})();
    onmessage = e => { const { l, r, rate } = e.data; const song = RM.analyse(l, r, rate, p => postMessage({ progress: p })); postMessage({ song }); };`], { type: 'text/javascript' }));
  // measures pcm from..to seconds on its own thread (a copy: the page keeps the song for sections and listening)
  function measure(pcm, section, onProgress) {
    const cut = c => (section ? c.slice(Math.round(section[0] * pcm.rate), Math.round(section[1] * pcm.rate)) : c.slice());
    const l = cut(pcm.l), r = cut(pcm.r);
    return new Promise((resolve, reject) => {
      const w = new Worker(workerUrl);
      w.onmessage = e => {
        const data = e.data.song;
        if (!data) return onProgress(e.data.progress);
        w.terminate();
        // browsers cut a decoded MP3 off at 0 dBFS, so a hot one has lost its real peaks: say so, don't show a wrong number
        data.peakCut = pcm.lossy && data.samplePeakMax > -0.01;
        if (data.peakCut) data.truePeakMax = data.plr = -150;
        resolve(data);
      };
      w.onerror = () => { w.terminate(); reject(new Error('Something went wrong while measuring this file.')); };
      w.postMessage({ l, r, rate: pcm.rate }, [l.buffer, r.buffer]);
    });
  }

  const setBox = (side, name, text, state) => { const b = $(`#${side}`); if (name !== null) b.querySelector('.name').textContent = name; b.querySelector('.status').textContent = text; b.dataset.state = state; };
  const about = s => `${clock(s.seconds)} · ${s.pcm.rate / 1000} kHz${s.section ? ` · using ${span(s.section)}` : ''}`;

  async function load(side, file) {
    const job = ++jobs[side], current = () => job === jobs[side], name = file.name.replace(/\.[^.]+$/, '');
    player.stop();
    songs[side] = null;
    busy[side] = true;
    $(`#${side}`).style.setProperty('--progress', 0);
    setBox(side, name, 'Reading the file…', 'busy');
    render();
    try {
      const pcm = await RoseDecode.decode(file);
      if (!current()) return;
      if (pcm.l.length < 8192) throw new Error('This file is too short to measure.');
      setBox(side, null, 'Measuring…', 'busy');
      const whole = await measure(pcm, null, p => { if (current()) $(`#${side}`).style.setProperty('--progress', p); });
      if (!current()) return;
      if (!valid(whole.integrated)) throw new Error('This file is silent, or too quiet to measure.');
      songs[side] = { name, pcm, seconds: whole.seconds, whole, section: null, data: whole, view: [0, whole.seconds], ...energy(pcm) };
      setBox(side, null, about(songs[side]), 'ready');
    } catch (e) { if (current()) setBox(side, null, e.message, 'error'); }
    if (current()) { busy[side] = false; render(); }
  }

  // compare only from..to of one song (null = all of it)
  async function setSection(side, section) {
    const s = songs[side], job = ++jobs[side];
    player.stop();
    s.section = section;
    strips[side].draw();
    if (!section) { s.data = s.whole; busy[side] = false; render(); return; }
    busy[side] = true;
    render();
    let data = null;
    try { data = await measure(s.pcm, section, () => {}); } catch { /* handled below */ }
    if (job !== jobs[side]) return;
    busy[side] = false;
    if (data && valid(data.integrated)) s.data = data;
    else { s.section = null; s.data = s.whole; strips[side].say('That part is silent, so the whole song is used.'); }
    render();
  }

  for (const side of SIDES) {
    const box = $(`#${side}`), input = box.querySelector('input');
    input.addEventListener('change', () => { if (input.files[0]) load(side, input.files[0]); input.value = ''; });
    let depth = 0;
    box.addEventListener('dragenter', () => { ++depth; box.classList.add('over'); });
    box.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; box.classList.remove('over'); } });
    box.addEventListener('drop', e => {
      depth = 0; box.classList.remove('over');
      const f = [...e.dataTransfer.files];
      if (f[0]) load(side, f[0]);
      if (f[1]) load(other(side), f[1]);
    });
  }
  // a file dropped next to a box must not make the browser leave the page
  for (const t of ['dragover', 'drop']) addEventListener(t, e => e.preventDefault());
  $('#swap').addEventListener('click', () => {
    player.stop();
    [songs.you, songs.ref] = [songs.ref, songs.you];
    for (const side of SIDES) setBox(side, songs[side].name, about(songs[side]), 'ready');
    render();
  });
  $('#whole').addEventListener('click', () => SIDES.forEach(s => songs[s].section && setSection(s, null)));
  $('#loudest').addEventListener('click', () => SIDES.forEach(s => setSection(s, loudest(songs[s].whole.timeline, LOUD))));

  // ---- picking a section: each song's level over time ----
  const BIN = 0.005, VIEW = 4; // seconds: the finest detail drawn, and the closest zoom
  function energy({ l, r, rate }) {
    const n = Math.ceil(l.length / rate / BIN), sum = new Float64Array(n + 1);
    let top = 0;
    for (let b = 0; b < n; ++b) {
      const a = Math.round(b * BIN * rate), z = Math.min(l.length, Math.round((b + 1) * BIN * rate));
      let e = 0;
      for (let i = a; i < z; ++i) e += l[i] * l[i] + r[i] * r[i];
      e /= Math.max(1, z - a);
      top = Math.max(top, e);
      sum[b + 1] = sum[b] + e;
    }
    return { sum, top };
  }

  const strips = Object.fromEntries(SIDES.map(side => {
    const root = $(`#strip-${side}`), canvas = root.querySelector('canvas'), label = root.querySelector('output');
    const fingers = new Map();
    let drag = null, pinch = null, note = '', head = -1;
    const song = () => songs[side], clamp = (v, a, b) => Math.min(b, Math.max(a, v));
    const x = t => { const [a, b] = song().view; return (t - a) / (b - a) * canvas.clientWidth; };
    const time = px => { const [a, b] = song().view; return clamp(a + px / canvas.clientWidth * (b - a), 0, song().seconds); };
    const tidy = v => Math.round(v * 100) / 100;
    const look = (from, size) => { const s = song(), n = clamp(size, Math.min(VIEW, s.seconds), s.seconds), a = clamp(from, 0, s.seconds - n); s.view = [a, a + n]; };
    const zoom = (factor, t) => { const [a, b] = song().view, n = clamp((b - a) * factor, Math.min(VIEW, song().seconds), song().seconds); look(t - (t - a) / (b - a) * n, n); }; // t stays where it is
    const pan = px => { const [a, b] = song().view; look(a + px / canvas.clientWidth * (b - a), b - a); };

    function draw(playhead = head) {
      const s = song(), w = canvas.clientWidth, h = canvas.clientHeight;
      head = playhead;
      if (!s || !w) return;
      const dpr = devicePixelRatio || 1, g = canvas.getContext('2d'), picked = drag?.section ?? s.section, [from, to] = picked ?? [0, s.seconds], [start, end] = s.view;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      const W = canvas.width, H = canvas.height, bins = s.sum.length - 1, at = px => start + px / W * (end - start);
      const smooth = 0.2 * Math.min(1, (end - start) / 90) ** 3; // zoomed out: average over a beat, or the kicks ripple against the pixels. Zoomed in: show each hit
      const colour = css(side === 'you' ? '--you' : '--ref');
      g.fillStyle = colour;
      for (let px = 0; px < W; ++px) { // average level in each pixel column, over a 30 dB range
        const a = clamp(Math.floor((at(px) - smooth) / BIN), 0, bins - 1), b = clamp(Math.floor((at(px + 1) + smooth) / BIN), a + 1, bins);
        const v = 10 * Math.log10((s.sum[b] - s.sum[a]) / (b - a) / s.top + 1e-9), bar = Math.max(dpr, clamp((v + 30) / 30, 0, 1) * (H - 8 * dpr)), t = at(px + 0.5);
        g.globalAlpha = t >= from && t <= to ? 0.85 : 0.2;
        g.fillRect(px, H - bar, 1, bar);
      }
      g.globalAlpha = 1;
      const line = t => { if (t >= start && t <= end) g.fillRect(clamp((t - start) / (end - start) * W - dpr, 0, W - 2 * dpr), 0, 2 * dpr, H); };
      if (picked) { line(from); line(to); }
      g.fillStyle = css('--text');
      if (playhead >= 0) line(playhead);
      if (end - start < s.seconds - 0.001) g.fillRect(start / s.seconds * W, 0, (end - start) / s.seconds * W, 3 * dpr); // which part of the song is in view
      label.textContent = busy[side] ? 'Measuring…' : note || (picked ? span(picked) : 'Whole song');
      canvas.setAttribute('aria-valuetext', picked ? span(picked) : 'whole song');
    }

    const grip = px => { // what a press here would do
      const sec = song()?.section;
      if (!sec) return 'new';
      if (Math.abs(px - x(sec[0])) < 9) return 'from';
      if (Math.abs(px - x(sec[1])) < 9) return 'to';
      return px > x(sec[0]) && px < x(sec[1]) ? 'move' : 'new';
    };
    const spread = () => { const [a, b] = [...fingers.values()]; return { mid: (a + b) / 2, gap: Math.max(20, Math.abs(a - b)) }; };
    canvas.addEventListener('pointerdown', e => {
      if (!song() || e.button) return;
      canvas.setPointerCapture(e.pointerId);
      fingers.set(e.pointerId, e.offsetX);
      if (fingers.size === 2) { drag = null; pinch = spread(); draw(); return; }
      if (fingers.size === 1) drag = { kind: grip(e.offsetX), x: e.offsetX, t: time(e.offsetX), was: song().section, section: null };
    });
    canvas.addEventListener('pointermove', e => {
      if (!song()) return;
      if (fingers.has(e.pointerId)) fingers.set(e.pointerId, e.offsetX);
      if (pinch) {
        if (fingers.size < 2) return;
        const now = spread(), t = time(pinch.mid);
        zoom(pinch.gap / now.gap, t); pan(pinch.mid - now.mid);
        pinch = now;
        draw();
        return;
      }
      if (!drag) { canvas.style.cursor = { new: 'crosshair', move: 'grab', from: 'ew-resize', to: 'ew-resize' }[grip(e.offsetX)]; return; }
      if (!drag.section && Math.abs(e.offsetX - drag.x) < 4) return;
      const over = e.offsetX < 0 ? e.offsetX : Math.max(0, e.offsetX - canvas.clientWidth);
      if (over) pan(over * 0.2); // dragging past the edge while zoomed in moves along the song
      const len = song().seconds, here = time(clamp(e.offsetX, 0, canvas.clientWidth)), min = Math.min(MIN, len);
      let a, b;
      if (drag.kind === 'move') { const size = drag.was[1] - drag.was[0]; a = clamp(drag.was[0] + here - drag.t, 0, len - size); b = a + size; }
      else {
        const fixed = drag.kind === 'from' ? drag.was[1] : drag.kind === 'to' ? drag.was[0] : drag.t;
        a = Math.min(fixed, here); b = Math.max(fixed, here);
        if (b - a < min) { if (here < fixed) a = Math.max(0, b - min); else b = Math.min(len, a + min); if (b - a < min) { a = Math.max(0, b - min); b = Math.min(len, a + min); } }
      }
      drag.section = [tidy(a), Math.min(len, tidy(b))];
      note = '';
      draw();
    });
    const lift = (e, keep) => {
      fingers.delete(e.pointerId);
      const d = drag;
      drag = null;
      if (!fingers.size) pinch = null;
      if (keep && d?.section) setSection(side, d.section); else draw();
    };
    canvas.addEventListener('pointerup', e => lift(e, true));
    canvas.addEventListener('pointercancel', e => lift(e, false));
    canvas.addEventListener('wheel', e => {
      const s = song();
      if (!s || e.ctrlKey && !e.deltaY) return;
      const unit = e.deltaMode === 1 ? 32 : 1, sideways = (e.deltaX || (e.shiftKey ? e.deltaY : 0)) * unit, full = s.view[1] - s.view[0] >= s.seconds - 0.001;
      if (Math.abs(sideways) >= Math.abs(e.deltaY * unit) && sideways) { if (full) return; pan(sideways * 0.5); }
      else { if (full && e.deltaY > 0) return; const on = { from: 0, to: 1 }[grip(e.offsetX)]; // pointing at an edge: keep that edge under the pointer
        zoom(Math.exp(clamp(e.deltaY * unit, -300, 300) * 0.003), on === undefined ? time(e.offsetX) : s.section[on]); } // fully zoomed out: let the page scroll
      e.preventDefault();
      draw();
    }, { passive: false });
    let wait = 0;
    canvas.addEventListener('keydown', e => { // arrows move the section, with Shift they move its end; finer steps when zoomed in
      const s = song();
      if (!s || e.ctrlKey || e.metaKey || e.altKey) return;
      const size = s.view[1] - s.view[0], close = { '+': 0.5, '=': 0.5, '-': 2, _: 2 }[e.key];
      if (close) { e.preventDefault(); zoom(close, clamp(s.section?.[0] ?? 0, ...s.view)); draw(); return; }
      const by = ({ ArrowLeft: -1, ArrowRight: 1 }[e.key] ?? 0) * (size > 30 ? 1 : 0.1);
      if (!by) return;
      e.preventDefault();
      let [a, b] = s.section ?? [0, Math.min(s.seconds, LOUD)];
      if (e.shiftKey) b = Math.min(s.seconds, Math.max(a + MIN, b + by));
      else if (s.section) { const d = Math.min(s.seconds - b, Math.max(-a, by)); a += d; b += d; }
      s.section = [tidy(a), Math.min(s.seconds, tidy(b))];
      const edge = e.shiftKey ? b : a;
      if (edge < s.view[0] || edge > s.view[1]) look(edge - size / 2, size);
      note = '';
      draw();
      clearTimeout(wait);
      wait = setTimeout(() => { if (songs[side] === s && s.section) setSection(side, s.section); }, 400);
    });
    new ResizeObserver(() => draw()).observe(canvas);
    return [side, { draw, say: t => { note = t; draw(); setTimeout(() => { note = ''; draw(); }, 4000); } }];
  }));

  // ---- listening: both songs run together, looped, and the switch only changes which one you hear ----
  const player = (() => {
    let ctx = null, playing = null, heard = 'you', frame = 0;
    const loud = side => songs[side].data.integrated;
    const gains = () => { const low = Math.min(loud('you'), loud('ref')); return { you: 10 ** ((low - loud('you')) / 20), ref: 10 ** ((low - loud('ref')) / 20) }; }; // only ever turned down, so nothing clips
    const range = side => songs[side].section ?? [0, songs[side].seconds];

    function start() {
      ctx ??= new AudioContext();
      ctx.resume();
      const level = gains(), at = ctx.currentTime + 0.05;
      playing = { at };
      for (const side of SIDES) {
        const { pcm } = songs[side], [a, b] = range(side), i = Math.round(a * pcm.rate), n = Math.min(pcm.l.length, Math.round(b * pcm.rate)) - i;
        const buffer = ctx.createBuffer(2, n, pcm.rate), src = ctx.createBufferSource(), gain = ctx.createGain();
        buffer.copyToChannel(pcm.l.subarray(i, i + n), 0); buffer.copyToChannel(pcm.r.subarray(i, i + n), 1);
        src.buffer = buffer; src.loop = true;
        gain.gain.value = side === heard ? level[side] : 0;
        src.connect(gain).connect(ctx.destination);
        src.start(at);
        playing[side] = { src, gain, level: level[side], from: a, length: n / pcm.rate };
      }
      follow();
      show();
    }
    function stop() {
      if (!playing) return;
      for (const side of SIDES) playing[side].src.stop();
      playing = null;
      cancelAnimationFrame(frame);
      for (const side of SIDES) strips[side].draw(-1);
      show();
    }
    function hear(side) {
      heard = side;
      if (playing) for (const s of SIDES) playing[s].gain.gain.setTargetAtTime(s === side ? playing[s].level : 0, ctx.currentTime, 0.008);
      show();
    }
    function follow() {
      if (!playing) return;
      const t = Math.max(0, ctx.currentTime - playing.at);
      for (const side of SIDES) strips[side].draw(playing[side].from + t % playing[side].length);
      frame = requestAnimationFrame(follow);
    }
    function show() {
      $('#play').textContent = playing ? 'Stop' : 'Play';
      for (const side of SIDES) $(`#hear-${side}`).setAttribute('aria-pressed', side === heard);
      if (!songs.you || !songs.ref) return;
      const d = loud('you') - loud('ref');
      $('#level').textContent = Math.abs(d) < 0.05 ? 'Both are equally loud.' : `Matched loudness: ${d > 0 ? 'your song' : 'the reference'} is turned down ${Math.abs(d).toFixed(1)} dB.`;
    }
    $('#play').addEventListener('click', () => (playing ? stop() : start()));
    for (const side of SIDES) $(`#hear-${side}`).addEventListener('click', () => hear(side));
    return { stop, show };
  })();

  // ---- results ----
  const num = (v, dec = 1) => (valid(v) ? (Math.abs(v) < 0.5 * 10 ** -dec ? 0 : v).toFixed(dec).replace('-', '−') : '–');
  const signed = (v, dec = 1) => (valid(v) && v >= 0.5 * 10 ** -dec ? '+' : '') + num(v, dec);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const row = (name, small, cells) => {
    const tr = el('tr'), th = el('th', '', name);
    th.scope = 'row';
    if (small) th.append(el('small', '', small));
    tr.append(th, ...cells.map(([cls, text]) => el('td', cls, text)));
    return tr;
  };

  function render() {
    const both = songs.you && songs.ref, working = busy.you || busy.ref;
    $('#swap').disabled = !both || working;
    $('#results').hidden = !both;
    $('#hint').hidden = !!both || !(songs.you || songs.ref);
    $('#hint').textContent = songs.you ? 'Now add the song you want to compare it with.' : 'Now add your own song.';
    if (!both) return;
    $('#measured').classList.toggle('working', working);
    for (const side of SIDES) setBox(side, null, about(songs[side]), 'ready');
    $('#using').textContent = songs.you.section || songs.ref.section ? 'Your song ' + (songs.you.section ? span(songs.you.section) : 'whole') + ', reference ' + (songs.ref.section ? span(songs.ref.section) : 'whole') : 'Whole songs';
    $('#play').disabled = working;
    for (const side of SIDES) strips[side].draw();
    $('#whole').disabled = !songs.you.section && !songs.ref.section;
    $('#loudest').disabled = SIDES.every(s => songs[s].seconds <= LOUD);
    if (working) return; // keep the last result on screen until both sides are ready
    player.show();

    const you = songs.you.data, ref = songs.ref.data;
    const w = RoseWords.summary(you, ref);
    $('#warnings').replaceChildren(...w.warnings.map(t => el('li', '', t)));
    $('#warnings').hidden = !w.warnings.length;
    $('#notes').replaceChildren(...w.notes.map(t => el('p', '', t)));

    const diffs = RoseWords.bandDiffs(you, ref);
    $('#bands').replaceChildren(...BANDS.slice(1).map((b, i) => {
      const v = diffs[i + 1], line = el('div', 'band'), label = el('div', 'band-name', b.name), track = el('div', 'track'), bar = el('i');
      label.append(el('small', '', b.range));
      const size = valid(v) ? Math.min(12, Math.abs(v)) / 12 * 50 : 0;
      bar.className = v > 0 ? 'more' : 'less';
      bar.style.width = size + '%';
      track.append(bar);
      line.append(label, track, el('div', 'band-value', valid(v) ? signed(v) + ' dB' : '–'));
      return line;
    }));

    const line = (name, unit, key) => { const a = you[key], b = ref[key]; return row(name, unit, [['you', num(a)], ['ref', num(b)], ['', signed(minus(a, b))]]); };
    $('#numbers').replaceChildren(line('Average', 'LUFS', 'integrated'), line('Loud parts', 'LUFS', 'loudShortTerm'), line('Peak to loudness (PLR)', 'dB', 'plr'));
    chart.set(you, ref);
  }

  // ---- spectrum ----
  const chart = (() => {
    const canvas = $('#spectrum'), readout = $('#readout'), COUNT = 480;
    const pad = { l: 36, r: 10, t: 10, b: 24 };
    let a = null, b = null, top = -18, hover = -1;
    const SPAN = 60;
    const plot = () => ({ x: pad.l, y: pad.t, w: canvas.clientWidth - pad.l - pad.r, h: canvas.clientHeight - pad.t - pad.b });
    const hzText = f => (f >= 1000 ? (f / 1000).toFixed(f >= 10000 ? 1 : 2) + ' kHz' : f.toFixed(0) + ' Hz');

    function set(you, ref) {
      const off = matchOffset(you, ref);
      a = curve(you, COUNT);
      b = curve(ref, COUNT).map(v => (v > -149 ? v + off : v));
      let peak = -150;
      for (let i = 0; i < COUNT; ++i) peak = Math.max(peak, a[i], b[i]);
      top = Math.ceil((peak + 2) / 6) * 6;
      $('#match').textContent = `The reference is moved ${signed(off)} dB so both sit at the same level. This compares tone, not loudness.`;
      draw();
    }
    function draw() {
      if (!a || !canvas.clientWidth) return;
      const dpr = devicePixelRatio || 1, g = canvas.getContext('2d'), p = plot();
      canvas.width = Math.round(canvas.clientWidth * dpr); canvas.height = Math.round(canvas.clientHeight * dpr);
      g.scale(dpr, dpr);
      const X = hz => p.x + Math.log(hz / 20) / Math.log(1000) * p.w, Y = v => p.y + Math.min(1, Math.max(0, (top - v) / SPAN)) * p.h;
      const xi = i => p.x + i / (COUNT - 1) * p.w;
      g.font = "12px 'Merriweather Sans', 'Trebuchet MS', sans-serif";
      g.textBaseline = 'middle';
      for (let v = top; v >= top - SPAN; v -= 12) {
        g.fillStyle = css('--grid'); g.fillRect(p.x, Math.round(Y(v)), p.w, 1);
        g.fillStyle = css('--dim'); g.textAlign = 'right'; g.fillText(String(v).replace('-', '−'), p.x - 6, Y(v));
      }
      let last = -99;
      for (const f of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
        const x = X(f);
        g.fillStyle = css(f === 100 || f === 1000 || f === 10000 ? '--grid-major' : '--grid'); g.fillRect(Math.round(x), p.y, 1, p.h);
        if (x - last > 34) { g.fillStyle = css('--dim'); g.textAlign = f === 20000 ? 'right' : 'center'; g.fillText(f >= 1000 ? f / 1000 + 'k' : f, f === 20000 ? x + pad.r : x, p.y + p.h + 12); last = x; }
      }
      const line = v => { g.beginPath(); for (let i = 0; i < COUNT; ++i) g[i ? 'lineTo' : 'moveTo'](xi(i), Y(v[i])); };
      // the gaps, where they are more than 1 dB: your colour where you have more, the reference's where it does
      const snap = i => Math.round(xi(i) * dpr) / dpr; // whole pixels, so neighbouring slices don't overlap into stripes
      for (let i = 0; i < COUNT; ++i) {
        const d = a[i] - b[i];
        if (Math.abs(d) < 1 || Math.max(a[i], b[i]) < top - SPAN) continue;
        g.globalAlpha = Math.min(0.32, 0.08 + Math.abs(d) * 0.03);
        g.fillStyle = css(d > 0 ? '--you' : '--ref');
        const y0 = Y(Math.max(a[i], b[i]));
        g.fillRect(snap(i - 0.5), y0, snap(i + 0.5) - snap(i - 0.5), Y(Math.min(a[i], b[i])) - y0);
      }
      g.globalAlpha = 1; g.lineJoin = 'round'; g.lineWidth = 2.5;
      g.strokeStyle = css('--ref'); g.setLineDash([6, 4]); line(b); g.stroke();
      g.strokeStyle = css('--you'); g.setLineDash([]); line(a); g.stroke();
      if (hover >= 0) {
        g.fillStyle = css('--dim'); g.fillRect(xi(hover), p.y, 1, p.h);
        for (const [v, c] of [[b, '--ref'], [a, '--you']]) { g.fillStyle = css(c); g.beginPath(); g.arc(xi(hover), Y(v[hover]), 4, 0, 7); g.fill(); }
      }
    }
    const show = i => {
      hover = i;
      const d = i < 0 ? 0 : a[i] - b[i];
      readout.textContent = i < 0 ? 'Point at the chart to read it' : `${hzText(curveHz(i, COUNT))}: ${Math.abs(d) < 0.05 ? 'the same' : `you have ${Math.abs(d).toFixed(1)} dB ${d > 0 ? 'more' : 'less'}`}`;
      draw();
    };
    const at = e => { const p = plot(), t = (e.offsetX - p.x) / p.w; show(t < 0 || t > 1 ? -1 : Math.round(t * (COUNT - 1))); };
    canvas.addEventListener('pointermove', at);
    canvas.addEventListener('pointerdown', at);
    canvas.addEventListener('pointerleave', () => show(-1));
    canvas.addEventListener('blur', () => show(-1));
    canvas.addEventListener('keydown', e => {
      const by = { ArrowLeft: -8, ArrowRight: 8 }[e.key];
      if (by) { e.preventDefault(); show(Math.min(COUNT - 1, Math.max(0, (hover < 0 ? COUNT / 2 : hover) + by))); }
    });
    new ResizeObserver(draw).observe(canvas);
    document.fonts.ready.then(draw);
    return { set, draw };
  })();

  // ---- light and dark: follows the system until the visitor picks one ----
  const system = matchMedia('(prefers-color-scheme: dark)');
  function theme(name) {
    document.documentElement.dataset.theme = name;
    $('#theme').textContent = name === 'dark' ? 'Light version' : 'Dark version'; // what a click gives you
    chart.draw();
    for (const side of SIDES) strips[side].draw();
  }
  $('#theme').addEventListener('click', () => {
    const name = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('rose-meter-theme', name); } catch { /* storage is off: it lasts until the page closes */ }
    theme(name);
  });
  system.addEventListener('change', () => {
    let picked = null;
    try { picked = localStorage.getItem('rose-meter-theme'); } catch { /* storage is off */ }
    if (!picked) theme(system.matches ? 'dark' : 'light');
  });
  theme(document.documentElement.dataset.theme);
  render();
  document.documentElement.dataset.ready = 'yes'; // index.html shows a message when this is missing
})();
