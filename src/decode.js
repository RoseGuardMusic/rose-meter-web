// Reads a dropped song into left / right samples at the file's OWN sample rate. The browser resamples to whatever
// rate its audio context has, which would shift true peak, so the rate is read from the file header first.
const RoseDecode = (() => {
  'use strict';
  const tag = (d, p, n = 4) => { let s = ''; for (let i = 0; i < n && p + i < d.byteLength; ++i) s += String.fromCharCode(d.getUint8(p + i)); return s; };

  function headerRate(buf) {
    const d = new DataView(buf), n = d.byteLength;
    if (n < 64) return 0;
    let p = 0;
    if (tag(d, 0, 3) === 'ID3') p = 10 + ((d.getUint8(6) & 127) << 21 | (d.getUint8(7) & 127) << 14 | (d.getUint8(8) & 127) << 7 | (d.getUint8(9) & 127));
    if (tag(d, 0) === 'RIFF' || tag(d, 0) === 'RF64') {
      for (let q = 12; q + 16 < n;) { if (tag(d, q) === 'fmt ') return d.getUint32(q + 12, true); const s = d.getUint32(q + 4, true); q += 8 + s + (s & 1); }
      return 0;
    }
    if (p + 22 < n && tag(d, p) === 'fLaC') return d.getUint8(p + 18) << 12 | d.getUint8(p + 19) << 4 | d.getUint8(p + 20) >> 4;
    if (tag(d, 4) === 'ftyp') { // MP4 / M4A: the rate in the mp4a sample entry
      const b = new Uint8Array(buf);
      for (let i = 8; i + 32 < n; ++i) if (b[i] === 0x6d && b[i + 1] === 0x70 && b[i + 2] === 0x34 && b[i + 3] === 0x61) { const r = d.getUint16(i + 28); if (r >= 8000) return r; }
      return 0;
    }
    if (tag(d, 0) === 'OggS') { const b = new Uint8Array(buf, 0, Math.min(n, 200)); for (let i = 0; i + 16 < b.length; ++i) if (b[i] === 1 && tag(d, i + 1, 6) === 'vorbis') return d.getUint32(i + 12, true); return 48000; }
    const rates = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
    for (let i = p, end = Math.min(n - 4, p + 200000); i < end; ++i) { // first MPEG audio frame
      if (d.getUint8(i) !== 0xff || (d.getUint8(i + 1) & 0xe0) !== 0xe0) continue;
      const v = d.getUint8(i + 1) >> 3 & 3, layer = d.getUint8(i + 1) >> 1 & 3, br = d.getUint8(i + 2) >> 4, sr = d.getUint8(i + 2) >> 2 & 3;
      if (v !== 1 && layer === 1 && br > 0 && br < 15 && sr < 3) return rates[v][sr];
    }
    return 0;
  }

  // AIFF / AIFC PCM: Chrome and Firefox can't decode it, and DJs have plenty of it
  function aiff(buf) {
    const d = new DataView(buf);
    if (tag(d, 0) !== 'FORM' || !/^AIF[FC]$/.test(tag(d, 8))) return null;
    let ch = 0, bits = 0, rate = 0, kind = 'NONE', from = 0, size = 0;
    for (let q = 12; q + 8 <= d.byteLength;) {
      const id = tag(d, q), s = d.getUint32(q + 4);
      if (id === 'COMM') {
        ch = d.getUint16(q + 8); bits = d.getUint16(q + 14);
        rate = (d.getUint32(q + 18) * 2 ** 32 + d.getUint32(q + 22)) * 2 ** ((d.getUint16(q + 16) & 0x7fff) - 16383 - 63); // 80-bit float
        if (tag(d, 8) === 'AIFC') kind = tag(d, q + 26);
      } else if (id === 'SSND') { from = q + 16 + d.getUint32(q + 8); size = s - 8; }
      q += 8 + s + (s & 1);
    }
    const bytes = Math.ceil(bits / 8), le = kind === 'sowt', float = /^fl32$/i.test(kind);
    if (!ch || !from || ![2, 3, 4].includes(bytes) || !(float || ['NONE', 'sowt', 'twos', 'in24', 'in32'].includes(kind))) return null;
    const frames = Math.floor(Math.min(size, d.byteLength - from) / (bytes * ch)), out = [new Float32Array(frames), new Float32Array(frames)];
    for (let c = 0; c < 2; ++c)
      for (let i = 0, q = from + Math.min(c, ch - 1) * bytes; i < frames; ++i, q += bytes * ch)
        out[c][i] = float ? d.getFloat32(q) : bytes === 2 ? d.getInt16(q, le) / 32768 : bytes === 4 ? d.getInt32(q, le) / 2147483648
          : (le ? d.getInt8(q + 2) << 16 | d.getUint16(q, true) : d.getInt8(q) << 16 | d.getUint16(q + 1)) / 8388608;
    return { l: out[0], r: out[1], rate: Math.round(rate) };
  }

  async function decode(file) {
    if (file.size > 600e6) throw new Error('This file is too big for the browser. Try a single song, up to about 15 minutes.');
    const buf = await file.arrayBuffer();
    const a = aiff(buf);
    if (a) return a;
    const rate = headerRate(buf), lossless = /^(RIFF|RF64|fLaC)$/.test(tag(new DataView(buf), 0));
    let audio;
    try {
      const ctx = new OfflineAudioContext(2, 1, rate >= 8000 && rate <= 96000 ? rate : 44100);
      audio = await ctx.decodeAudioData(buf); // empties buf
    } catch { throw new Error('This browser can’t read that file. WAV, FLAC, MP3 and AIFF work best.'); }
    const l = audio.getChannelData(0).slice(), r = audio.numberOfChannels > 1 ? audio.getChannelData(1).slice() : l.slice();
    return { l, r, rate: audio.sampleRate, lossy: !lossless };
  }
  return { decode, headerRate };
})();
