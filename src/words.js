// The page's words: warnings, only when your song has a phase problem, and quieter notes about true peak and the files.
const RoseWords = (() => {
  'use strict';
  const { valid, minus, thirds } = RoseMeter;
  const db = v => Math.abs(v).toFixed(1) + ' dB';
  const plain = ['', 'sub', 'kick and bass', 'low mids', 'mids', 'highs'];

  const bandDiffs = (you, ref) => you.bands.map((y, b) => (b ? minus(y.vsMix, ref.bands[b].vsMix) : 0));

  function summary(you, ref) {
    const out = { warnings: [], notes: [] };
    // phase, only when there is a problem: a sub or kick that shrinks in mono, or a band where left and right cancel
    // (-3 dB is where unrelated sides land, so clearly below that is real cancelling)
    const lost = b => (you.bands[b].vsMix > -25 && valid(you.bands[b].mono) ? -you.bands[b].mono : 0); // a nearly empty band doesn't matter
    const low = [1, 2].filter(b => lost(b) >= 1).sort((a, b) => you.bands[b].vsMix - you.bands[a].vsMix)[0]; // the louder one
    const high = [3, 4, 5].reduce((m, b) => (lost(b) > lost(m) ? b : m));
    if (low) out.warnings.push(low === 1 ? `Your sub loses ${db(lost(1))} in mono, so it can sound weaker on a club system.` : `Your kick and bass lose ${db(lost(2))} in mono, so they can sound weaker on a club system.`);
    if (lost(high) >= 3.5) out.warnings.push(`Your ${plain[high]} lose ${db(lost(high))} in mono, because left and right are cancelling each other.`);

    // true peak goes with the MP3 note, as one paragraph
    const peak = you.peakCut ? 'Your true peak is above 0 dBTP, so it can distort.'
      : you.truePeakMax > 0.05 ? `Your true peak is +${you.truePeakMax.toFixed(1)} dBTP. Above 0 it can distort once it’s turned into an MP3 or a stream.` : '';
    const cut = [you.peakCut && 'your song', ref.peakCut && 'the reference'].filter(Boolean).join(' and ');
    const mp3 = cut && `Browsers cut an MP3 off at 0 dB, so the PLR of ${cut} can’t be read here. Use a WAV, FLAC or AIFF for that.`;
    if (peak || mp3) out.notes.push([peak, mp3].filter(Boolean).join(' '));
    const t = thirds(ref);
    if (valid(t[27]) && t[29] < t[27] - 20) out.notes.push('The reference drops away above 16 kHz, which is typical of an MP3. Ignore the far right of the chart.');
    if (you.seconds >= RoseMeter.MAX_SECONDS || ref.seconds >= RoseMeter.MAX_SECONDS) out.notes.push('Only the first 15 minutes of a file are measured.');
    return out;
  }
  return { summary, bandDiffs };
})();
