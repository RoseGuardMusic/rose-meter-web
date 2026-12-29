// Rose Meter's measuring code for the browser: a port of the plugin's Dsp.cpp, Reference.cpp and Report.cpp
// (meter-suite/Source). test/compare.mjs checks it against the plugin on real songs; if you change
// one, change the other. A classic script (not a module) so index.html also works opened straight from disk;
// the factory's own source becomes the worker (see main.js), so it must not use anything outside itself.
const RoseMeterFactory = function () {
  'use strict';
  const FLOOR = -150;
  const powerToDb = p => (p > 0 ? Math.max(FLOOR, 10 * Math.log10(p)) : FLOOR);
  const gainToDb = g => (g > 0 ? Math.max(FLOOR, 20 * Math.log10(g)) : FLOOR);
  const valid = v => v > -149;
  const minus = (a, b) => (valid(a) && valid(b) ? a - b : FLOOR);

  const BANDS = [
    { name: 'Full range', range: '', lo: 0, hi: 0 },
    { name: 'Sub', range: '20–60 Hz', lo: 20, hi: 60 },
    { name: 'Kick / bass', range: '60–150 Hz', lo: 60, hi: 150 },
    { name: 'Low-mid', range: '150–500 Hz', lo: 150, hi: 500 },
    { name: 'Mid', range: '500 Hz–4 kHz', lo: 500, hi: 4000 },
    { name: 'High', range: '4 kHz and up', lo: 4000, hi: 0 },
  ];
  const MAX_SECONDS = 900; // like the plugin

  // Butterworth 2nd-order section (TPT state-variable form); low() and high() each return one output
  class Svf {
    constructor(fc, fs) {
      const g = Math.tan(Math.PI * fc / fs);
      this.k = Math.SQRT2;
      this.a1 = 1 / (1 + g * (g + this.k)); this.a2 = g * this.a1; this.a3 = g * this.a2;
      this.ic1 = 0; this.ic2 = 0;
    }
    low(x) {
      const v3 = x - this.ic2, v1 = this.a1 * this.ic1 + this.a2 * v3, v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3;
      this.ic1 = 2 * v1 - this.ic1; this.ic2 = 2 * v2 - this.ic2;
      return v2;
    }
    high(x) {
      const v3 = x - this.ic2, v1 = this.a1 * this.ic1 + this.a2 * v3, v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3;
      this.ic1 = 2 * v1 - this.ic1; this.ic2 = 2 * v2 - this.ic2;
      return x - this.k * v1 - v2;
    }
  }
  const low4 = (fc, fs) => { const a = new Svf(fc, fs), b = new Svf(fc, fs); return x => b.low(a.low(x)); };
  const high4 = (fc, fs) => { const a = new Svf(fc, fs), b = new Svf(fc, fs); return x => b.high(a.high(x)); };

  function bandPass(input, band, fs) {
    const d = BANDS[band], out = new Float32Array(input.length);
    const useHp = d.lo > 0, useLp = d.hi > 0 && d.hi < fs * 0.45;
    const h1 = new Svf(d.lo || 100, fs), h2 = new Svf(d.lo || 100, fs), l1 = new Svf(d.hi || 100, fs), l2 = new Svf(d.hi || 100, fs);
    for (let i = 0; i < input.length; ++i) {
      let x = input[i];
      if (useHp) x = h2.high(h1.high(x));
      if (useLp) x = l2.low(l1.low(x));
      out[i] = x;
    }
    return out;
  }

  // BS.1770 K-weighting for any sample rate
  class KWeighting {
    constructor(fs) {
      {
        const f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
        const K = Math.tan(Math.PI * f0 / fs), Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416), a0 = 1 + K / Q + K * K;
        this.b0 = (Vh + Vb * K / Q + K * K) / a0; this.b1 = 2 * (K * K - Vh) / a0; this.b2 = (Vh - Vb * K / Q + K * K) / a0;
        this.a1 = 2 * (K * K - 1) / a0; this.a2 = (1 - K / Q + K * K) / a0;
      }
      {
        const f0 = 38.13547087602444, Q = 0.5003270373238773, K = Math.tan(Math.PI * f0 / fs), a0 = 1 + K / Q + K * K;
        this.c1 = 2 * (K * K - 1) / a0; this.c2 = (1 - K / Q + K * K) / a0;
      }
      this.z1 = this.z2 = this.y1 = this.y2 = 0;
    }
    process(x) {
      const s = this.b0 * x + this.z1;
      this.z1 = this.b1 * x - this.a1 * s + this.z2; this.z2 = this.b2 * x - this.a2 * s;
      const y = s + this.y1;
      this.y1 = -2 * s - this.c1 * y + this.y2; this.y2 = s - this.c2 * y;
      return y;
    }
  }

  // 4x oversampled true peak (polyphase Kaiser-windowed sinc, 24 taps per phase), highest value of a channel
  function truePeak(x) {
    const P = 4, T = 24, N = P * T, centre = (N - 1) / 2, beta = 7;
    const bessel0 = v => { let s = 1, t = 1; for (let k = 1; k < 30; ++k) { t *= (v / (2 * k)) * (v / (2 * k)); s += t; } return s; };
    const h = new Float64Array(N);
    for (let n = 0; n < N; ++n) {
      const v = (n - centre) / P, r = (n - centre) / centre;
      const sinc = Math.abs(v) < 1e-12 ? 1 : Math.sin(Math.PI * v) / (Math.PI * v);
      h[n] = sinc * bessel0(beta * Math.sqrt(Math.max(0, 1 - r * r))) / bessel0(beta);
    }
    let best = 0;
    for (let p = 0; p < P; ++p) {
      const c = new Float64Array(T);
      let sum = 0;
      for (let t = 0; t < T; ++t) sum += h[p + t * P];
      for (let t = 0; t < T; ++t) c[T - 1 - t] = h[p + t * P] / sum; // newest sample last
      for (let i = 0; i < x.length; ++i) {
        let acc = 0;
        const from = i - T + 1;
        if (from >= 0) for (let t = 0; t < T; ++t) acc += c[t] * x[from + t];
        else for (let t = -from; t < T; ++t) acc += c[t] * x[from + t];
        if (acc > best) best = acc; else if (-acc > best) best = -acc;
      }
    }
    return best;
  }

  // EBU R128 / BS.1770-4: 10 ms sub-blocks, momentary 400 ms, short-term 3 s, gated integrated loudness
  function loudness(l, r, sr) {
    const RING = 300, BINS = 1000;
    const kl = new KWeighting(sr), kr = new KWeighting(sr);
    const subLen = Math.max(1, Math.round(sr / 100)), serHop = Math.max(1, Math.round(sr * 0.1));
    const ring = new Float64Array(RING), histE = new Float64Array(BINS), histN = new Float64Array(BINS);
    let acc = 0, sub = 0, blocks = 0, ser = 0, m = FLOOR, s = FLOOR;
    const momentary = [], shortTerm = [];
    const mean = count => { let t = 0; for (let k = 0; k < count; ++k) t += ring[(blocks - 1 - k + RING * 10) % RING]; return t / count; };
    for (let i = 0; i < l.length; ++i) {
      const a = kl.process(l[i]), b = kr.process(r[i]);
      acc += a * a + b * b;
      if (++sub >= subLen) {
        ring[blocks % RING] = acc / subLen;
        acc = 0; sub = 0; ++blocks;
        const p = mean(40);
        m = -0.691 + powerToDb(p);
        s = -0.691 + powerToDb(mean(RING));
        if (blocks >= 40 && blocks % 10 === 0) {
          const lufs = -0.691 + 10 * Math.log10(Math.max(p, 1e-30));
          if (lufs > -70) { const bin = Math.min(BINS - 1, Math.max(0, Math.trunc((lufs + 70) * 10))); histE[bin] += p; ++histN[bin]; }
        }
      }
      if (++ser === serHop) { ser = 0; momentary.push(m); shortTerm.push(s); }
    }
    let integrated = FLOOR, e = 0, n = 0;
    for (let i = 0; i < BINS; ++i) { e += histE[i]; n += histN[i]; }
    if (n > 0) {
      const gate = -0.691 + 10 * Math.log10(e / n) - 10;
      const first = Math.min(BINS, Math.max(0, Math.ceil((gate + 70) * 10)));
      let e2 = 0, n2 = 0;
      for (let i = first; i < BINS; ++i) { e2 += histE[i]; n2 += histN[i]; }
      if (n2 > 0) integrated = -0.691 + powerToDb(e2 / n2);
    }
    return { integrated, momentary, shortTerm };
  }

  // "loud parts": the 95th percentile of the non-silent values, roughly the drop
  function loudPart(values) {
    const v = values.filter(x => x >= -70).sort((a, b) => a - b);
    return v.length ? v[Math.trunc((v.length - 1) * 0.95)] : FLOOR;
  }
  const maxOf = v => v.reduce((a, b) => Math.max(a, b), FLOOR);

  // Phase between left and right: correlation (1 = the same, 0 = unrelated, below 0 = out of phase; as in the plugin),
  // and mono, the level change in dB when both are summed: 0 = nothing lost, -3 = unrelated, lower = they cancel.
  // The mono loss is only on this page.
  function phase(l, r) {
    let lr = 0, ll = 0, rr = 0;
    for (let i = 0; i < l.length; ++i) { lr += l[i] * r[i]; ll += l[i] * l[i]; rr += r[i] * r[i]; }
    const d = Math.sqrt(ll * rr), all = ll + rr;
    return { correlation: d > 1e-12 ? Math.min(1, Math.max(-1, lr / d)) : 0, mono: all > 1e-12 ? Math.max(-60, Math.min(0, powerToDb((all + 2 * lr) / (2 * all)))) : FLOOR };
  }

  // in-place radix-2 FFT
  function makeFft(N) {
    const bits = Math.log2(N), rev = new Uint32Array(N), cos = new Float64Array(N / 2), sin = new Float64Array(N / 2);
    for (let i = 0; i < N; ++i) { let x = i, y = 0; for (let b = 0; b < bits; ++b) { y = (y << 1) | (x & 1); x >>= 1; } rev[i] = y; }
    for (let i = 0; i < N / 2; ++i) { cos[i] = Math.cos(2 * Math.PI * i / N); sin[i] = -Math.sin(2 * Math.PI * i / N); }
    return (re, im) => {
      for (let i = 0; i < N; ++i) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
      for (let size = 2; size <= N; size *= 2) {
        const half = size / 2, step = N / size;
        for (let i = 0; i < N; i += size)
          for (let j = 0, k = 0; j < half; ++j, k += step) {
            const a = i + j, b = a + half, tr = re[b] * cos[k] - im[b] * sin[k], ti = re[b] * sin[k] + im[b] * cos[k];
            re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
          }
      }
    };
  }

  // average power spectrum of the mid signal: 8192-point Hann, half overlapped
  const FFT_SIZE = 8192;
  function welch(l, r) {
    const N = FFT_SIZE, fft = makeFft(N), win = new Float64Array(N), re = new Float64Array(N), im = new Float64Array(N), acc = new Float64Array(N / 2 + 1);
    let sum = 0, frames = 0;
    for (let i = 0; i < N; ++i) { win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N); sum += win[i]; }
    const norm = 2 / sum;
    for (let pos = 0; pos + N <= l.length; pos += N / 2, ++frames) {
      for (let i = 0; i < N; ++i) { re[i] = 0.5 * (l[pos + i] + r[pos + i]) * win[i]; im[i] = 0; }
      fft(re, im);
      for (let k = 0; k <= N / 2; ++k) acc[k] += (re[k] * re[k] + im[k] * im[k]) * norm * norm;
    }
    if (frames) for (let k = 0; k <= N / 2; ++k) acc[k] /= frames;
    return acc;
  }

  // everything about one song. l, r: Float32Array at the file's own sample rate
  function analyse(l, r, sampleRate, onProgress = () => {}) {
    const len = Math.min(l.length, Math.floor(sampleRate * MAX_SECONDS));
    l = l.subarray(0, len); r = r.subarray(0, len);
    const steps = 9; let done = 0;
    const step = () => onProgress(++done / steps);
    const song = { sampleRate, seconds: len / sampleRate, cut: false };
    const main = loudness(l, r, sampleRate); step();
    song.integrated = main.integrated;
    song.timeline = Float32Array.from(main.momentary); // every 0.1 s
    song.loudShortTerm = loudPart(main.shortTerm); song.shortTermMax = maxOf(main.shortTerm);
    song.loudMomentary = loudPart(main.momentary); song.momentaryMax = maxOf(main.momentary);
    let pk = 0;
    for (const c of [l, r]) for (let i = 0; i < len; ++i) { const a = Math.abs(c[i]); if (a > pk) pk = a; }
    song.samplePeakMax = gainToDb(pk);
    song.truePeakMax = gainToDb(Math.max(pk, truePeak(l), truePeak(r))); step();
    song.plr = minus(song.truePeakMax, song.integrated);
    Object.assign(song, phase(l, r)); step(); // correlation and mono
    song.power = welch(l, r); step();
    song.bands = [null];
    for (let b = 1; b < BANDS.length; ++b) {
      const bl = bandPass(l, b, sampleRate), br = bandPass(r, b, sampleRate);
      const integrated = loudness(bl, br, sampleRate).integrated;
      song.bands.push({ integrated, vsMix: minus(integrated, song.integrated), ...phase(bl, br) });
      step();
    }
    return song;
  }

  // the loudest stretch of `seconds` in a timeline, as [from, to] in seconds
  function loudest(timeline, seconds) {
    const n = Math.round(seconds * 10);
    if (timeline.length <= n) return null;
    let sum = 0, best = -1, at = 0;
    for (let i = 0; i < timeline.length; ++i) {
      sum += Math.pow(10, timeline[i] / 10);
      if (i >= n) sum -= Math.pow(10, timeline[i - n] / 10);
      if (i >= n - 1 && sum > best) { best = sum; at = i - n + 1; }
    }
    return [at / 10, at / 10 + seconds];
  }

  // ---- comparing two songs ----
  const binHz = song => song.sampleRate / FFT_SIZE;

  function bandPowerDb(song, lo, hi) { // power in [lo, hi) Hz, bins weighted by how much of them lies inside
    const w = binHz(song), last = song.power.length - 1;
    let p = 0;
    for (let k = Math.max(1, Math.floor(lo / w - 0.5)), end = Math.min(last, Math.ceil(hi / w + 0.5)); k <= end; ++k) {
      const ov = Math.min((k + 0.5) * w, hi) - Math.max((k - 0.5) * w, lo);
      if (ov > 0) p += song.power[k] * ov / w;
    }
    return p > 1e-15 ? 10 * Math.log10(p) : FLOOR;
  }

  // 1/3-octave levels, 20 Hz - 20 kHz (31 values), and how far to move the reference so both agree on average from 100 Hz to 10 kHz
  const thirds = song => Array.from({ length: 31 }, (_, i) => { const fc = 1000 * Math.pow(2, (i - 17) / 3); return bandPowerDb(song, fc * Math.pow(2, -1 / 6), fc * Math.pow(2, 1 / 6)); });
  function matchOffset(you, ref) {
    const a = thirds(you), b = thirds(ref);
    let sum = 0, n = 0;
    for (let i = 7; i <= 27; ++i) if (valid(a[i]) && valid(b[i])) { sum += a[i] - b[i]; ++n; }
    return n ? sum / n : 0;
  }

  // smooth curve for the chart: density per 1/6 octave at `count` log-spaced points, tilted 4.5 dB/oct around 1 kHz
  function curve(song, count) {
    const cum = new Float64Array(song.power.length + 1), w = binHz(song), last = song.power.length - 1;
    for (let k = 0; k <= last; ++k) cum[k + 1] = cum[k] + song.power[k];
    const at = k => { const i = Math.min(cum.length - 2, Math.floor(k)); return cum[i] + (cum[i + 1] - cum[i]) * (k - i); };
    return Float64Array.from({ length: count }, (_, i) => {
      const f = curveHz(i, count), half = Math.pow(2, 1 / 12);
      if (f / half > song.sampleRate / 2) return FLOOR;
      const k0 = Math.min(last, f / half / w), k1 = Math.min(last, f * half / w);
      let p;
      if (k1 - k0 < 1) { const kc = Math.min(last - 1, f / w), j = Math.floor(kc); p = song.power[j] * (1 - (kc - j)) + song.power[j + 1] * (kc - j); }
      else p = (at(k1 + 0.5) - at(k0 + 0.5)) / (k1 - k0);
      // per 8192 bins at 44.1 kHz, so songs at different sample rates line up
      return powerToDb(p * (44100 / FFT_SIZE) / w) + 4.5 * Math.log2(f / 1000);
    });
  }
  const curveHz = (i, count) => 20 * Math.pow(1000, i / (count - 1));

  return { BANDS, MAX_SECONDS, FFT_SIZE, valid, minus, analyse, loudest, thirds, matchOffset, curve, curveHz };
};
const RoseMeter = RoseMeterFactory();
if (typeof module !== 'undefined') module.exports = RoseMeter;
