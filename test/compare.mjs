// Checks src/loudness.js against the plugin: both measure the same songs, every number must agree.
//   node test/compare.mjs [song files...]     (default: generated test loops in ..\meter-suite\test-output)
// Needs ffmpeg on PATH and a built MainScopeTest.exe (..\meter-suite\tools\build.cmd --no-install).
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url)), suite = path.resolve(here, '../../meter-suite');
const RM = createRequire(import.meta.url)('../src/loudness.js');
const exe = path.join(suite, 'build/MainScopeTest_artefacts/Release/MainScopeTest.exe');
const files = process.argv.length > 2 ? process.argv.slice(2) : ['ref-house.wav', 'reference-test.wav', 'reference-same.wav', 'kick-test.wav'].map(f => path.join(suite, 'test-output', f));
const run = (cmd, args) => execFileSync(cmd, args, { maxBuffer: 2 ** 30, stdio: ['ignore', 'pipe', 'ignore'] });

function decode(file) {
  const [rate, ch] = String(run('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate,channels', '-of', 'csv=p=0', file])).trim().split(',').map(Number);
  const raw = run('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a:0', '-f', 'f32le', '-']);
  const x = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + (raw.length & ~3)));
  const n = Math.floor(x.length / ch), l = new Float32Array(n), r = new Float32Array(n);
  for (let i = 0; i < n; ++i) { l[i] = x[i * ch]; r[i] = x[i * ch + (ch > 1 ? 1 : 0)]; }
  return { l, r, rate };
}

// the plugin's Export report, as { 'row name': [numbers] }
export function pluginRows(song) {
  const rows = {};
  for (const line of String(run(exe, ['--report', song])).split(/\r?\n/)) {
    const c = line.split('|').map(s => s.trim()).slice(1, -1);
    if (c.length >= 2) rows[c[0]] = c.slice(1).map(v => (v === '-' ? -150 : parseFloat(v)));
  }
  return rows;
}
export function check(song, P) {
  const names = ['Sub 20-60 Hz', 'Kick / bass 60-150 Hz', 'Low-mid 150-500 Hz', 'Mid 500 Hz-4 kHz', 'High 4 kHz+'];
  const hz = ['20', '25', '31.5', '40', '50', '63', '80', '100', '125', '160', '200', '250', '315', '400', '500', '630', '800', '1k', '1.25k', '1.6k', '2k', '2.5k', '3.15k', '4k', '5k', '6.3k', '8k', '10k', '12.5k', '16k', '20k'];
  const list = [
    ['Integrated (LUFS)', song.integrated], ['Loud parts, short-term 3 s (LUFS)', song.loudShortTerm], ['Loud parts, momentary 0.4 s (LUFS)', song.loudMomentary],
    ['Short-term max (LUFS)', song.shortTermMax], ['Momentary max (LUFS)', song.momentaryMax], ['True peak max (dBTP)', song.truePeakMax], ['Sample peak max (dBFS)', song.samplePeakMax],
    ['PLR, true peak - integrated (dB)', song.plr],
    ['All', song.correlation, 0, 0.01],
    ...names.flatMap((n, i) => [[n, song.bands[i + 1].integrated, 0], [n, song.bands[i + 1].vsMix, 1], [n, song.bands[i + 1].correlation, 2, 0.01]]),
    ...RM.thirds(song).map((v, i) => [hz[i], v, 0]),
  ];
  let worst = 0, where = '', bad = [];
  for (const [name, mine, col = 0, tol = 0.1] of list) {
    const theirs = P[name]?.[col];
    if (theirs === undefined) { bad.push(`${name}: missing in the plugin's report`); continue; }
    if (theirs < -149 && mine < -120) continue;
    // the report is rounded (0.1 dB / 0.01), so half a step of the difference is rounding
    const d = Math.max(0, Math.abs(mine - theirs) - tol / 2);
    if (d / tol > worst) { worst = d / tol; where = `${name}: web ${mine.toFixed(3)}, plugin ${theirs}`; }
    if (d > tol) bad.push(`${name}: web ${mine.toFixed(3)}, plugin ${theirs}`);
  }
  return { count: list.length, worst, where, bad };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!existsSync(exe)) { console.error('Build the plugin tests first: ' + exe); process.exit(1); }
  let failed = 0;
  for (const f of files) {
    const { l, r, rate } = decode(f), t = performance.now();
    const song = RM.analyse(l, r, rate), ms = performance.now() - t;
    const c = check(song, pluginRows(f));
    failed += c.bad.length;
    console.log(`${c.bad.length ? 'FAIL' : ' ok '} ${path.basename(f)} (${song.seconds.toFixed(0)} s, ${rate} Hz, ${(ms / 1000).toFixed(1)} s to measure): ${c.count} numbers, largest difference beyond rounding ${(c.worst * 0.1).toFixed(3)} dB${c.where ? ' at ' + c.where : ''}`);
    for (const b of c.bad) console.log('       ' + b);
  }
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
  process.exit(failed ? 1 : 0);
}
