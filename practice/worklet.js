// Practice player audio: mixes the song's stems, slows or speeds them up
// without changing pitch (WSOLA), and renders the click into the same output,
// so the click can never drift from the music.
//
// Time bookkeeping: one straight line maps output samples to song time,
//   song(o) = baseSong + (o - baseOut) * speed      (both in samples)
// re-based whenever the user seeks, changes speed or presses play. Each
// stretch frame takes the song audio centred on song(frame centre), and the
// click fires when song(o) crosses a beat. Both read the same line.

const N = 2048; // frame length
const HS = N / 2; // output hop (50% overlap; Hann windows sum to 1)
const TOL = 384; // how far (samples) a frame may shift to line up with the last one
const DEC = 4; // decimation for the coarse alignment search

class PracticeProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.stems = []; // [{ ch: [Float32Array, Float32Array], gain, target }]
    this.length = 0;
    this.guide = null; // decimated mono mix, for alignment search
    this.playing = false;
    this.speed = 1;
    this.volume = 1;
    this.volTarget = 1;
    this.click = { on: false, gain: 0.6, target: 0.6 };
    this.grid = null; // { interval (samples), first (samples), perBar, accents: Set }
    this.preroll = -Infinity; // song time (samples) before which the music is silent
    this.countEnd = -Infinity; // song time before which count-in clicks sound even with the click off
    this.out = 0; // output sample counter
    this.baseOut = 0;
    this.baseSong = 0;
    this.win = new Float32Array(N);
    for (let i = 0; i < N; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
    this.resetStretch();
    this.clickBuf = this.makeClicks();
    this.voices = []; // active clicks: { buf, i }
    this.lastBeat = null;
    this.tick = 0;
    this.split = false; // tests: music on the left channel only, click on the right
    this.port.onmessage = (e) => this.onMessage(e.data);
  }

  resetStretch() {
    this.acc = [new Float32Array(N), new Float32Array(N)]; // overlap-add accumulator
    this.ready = [new Float32Array(HS), new Float32Array(HS)]; // finished samples
    this.readyPos = HS; // nothing ready
    this.frameOut = this.out; // output position of the next frame's start
    this.prevStart = null; // song sample where the previous frame started
  }

  makeClicks() {
    const make = (freq, len, amp) => {
      const b = new Float32Array(Math.round(sampleRate * len));
      for (let i = 0; i < b.length; i++) {
        const t = i / sampleRate;
        b[i] = amp * Math.sin(2 * Math.PI * freq * t) * Math.exp(-t * 90) * Math.min(1, i / 16);
      }
      return b;
    };
    return { accent: make(1760, 0.06, 1), beat: make(1175, 0.05, 0.7) };
  }

  onMessage(m) {
    switch (m.type) {
      case "load": {
        this.stems = m.stems.map((s) => ({ ch: s.length === 1 ? [s[0], s[0]] : s, gain: 1, target: 1 }));
        // A click-only song has no stems; it runs for the length it's given.
        this.length = m.length ? Math.round(m.length * sampleRate) : Math.max(0, ...this.stems.map((s) => s.ch[0].length));
        this.buildGuide();
        this.playing = false;
        this.seekTo(0);
        break;
      }
      case "grid": {
        // { beatsPerBar, beatUnit, sections: [{ from, to, bpm, firstDownbeat }] }
        // (seconds). The click only plays inside a section; each section has
        // its own grid, e.g. a song that slows down and is counted back in.
        // Without sections the grid covers the whole song.
        const gr = m.grid;
        if (!gr || !(gr.sections?.length || gr.bpm)) {
          this.grid = null;
          break;
        }
        // bpm = clicks per minute on the beat unit (in 6/8, eighth notes).
        const secs = gr.sections?.length ? gr.sections : [{ from: -Infinity, to: Infinity, bpm: gr.bpm, firstDownbeat: gr.firstDownbeat }];
        this.grid = {
          perBar: gr.beatsPerBar || 4,
          // 6/8 is felt in two: a lighter accent on beat 4 as well as beat 1.
          secondary: gr.beatsPerBar === 6 && gr.beatUnit === 8 ? 3 : -1,
          sections: secs.map((x, index) => ({
            index,
            from: x.from * sampleRate,
            to: x.to * sampleRate,
            interval: (60 / x.bpm) * sampleRate,
            first: x.firstDownbeat * sampleRate,
          })),
        };
        break;
      }
      case "debug":
        this.split = !!m.split;
        break;
      case "seek":
        this.seekTo(m.t * sampleRate);
        break;
      case "play":
        // (Only inside a section: the free parts between sections just play.)
        if (m.countIn && this.grid && this.sectionAt(this.songAt(this.out))) {
          // One bar of clicks on the grid, leading into the next downbeat. The
          // music comes back in at the paused position (on or just before it).
          const pos = this.songAt(this.out);
          const sec = this.sectionAt(pos);
          const bar = sec.interval * this.grid.perBar;
          const nextDown = sec.first + Math.ceil((pos - sec.first - 0.25 * sec.interval) / bar) * bar;
          this.countSec = sec;
          this.preroll = pos;
          this.countEnd = nextDown;
          this.rebase(nextDown - bar);
        } else {
          this.preroll = -Infinity;
          this.countEnd = -Infinity;
          this.rebase(this.songAt(this.out));
        }
        this.lastBeat = null;
        this.playing = true;
        break;
      case "pause": {
        const pos = Math.max(this.songAt(this.out), this.preroll === -Infinity ? 0 : this.preroll);
        this.playing = false;
        this.seekTo(pos);
        break;
      }
      case "params":
        if (m.speed !== undefined && m.speed !== this.speed) {
          const pos = this.songAt(this.out);
          this.speed = m.speed;
          this.rebase(pos);
        }
        if (m.volume !== undefined) this.volTarget = m.volume;
        if (m.gains) m.gains.forEach((g, i) => this.stems[i] && (this.stems[i].target = g));
        if (m.clickOn !== undefined) this.click.on = m.clickOn;
        if (m.clickGain !== undefined) this.click.target = m.clickGain;
        break;
    }
  }

  sectionAt(s) {
    for (const sec of this.grid.sections) if (s >= sec.from && s < sec.to) return sec;
    return null;
  }

  buildGuide() {
    const n = Math.floor(this.length / DEC);
    const g = new Float32Array(n);
    for (const s of this.stems) {
      const [l, r] = s.ch;
      for (let i = 0; i < n; i++) {
        const j = i * DEC;
        g[i] += (l[j] || 0) + (r[j] || 0);
      }
    }
    this.guide = g;
  }

  songAt(o) {
    return this.baseSong + (o - this.baseOut) * this.speed;
  }

  rebase(songPos) {
    this.baseSong = songPos;
    this.baseOut = this.out;
    this.resetStretch();
  }

  seekTo(songPos) {
    this.preroll = -Infinity;
    this.countEnd = -Infinity;
    this.lastBeat = null;
    this.voices = [];
    this.rebase(Math.max(0, Math.min(songPos, this.length)));
    this.port.postMessage({ type: "pos", t: this.baseSong / sampleRate });
  }

  // Sample of the mixed song at integer position p (0 outside the song).
  mixInto(dst0, dst1, start, count, weight) {
    for (const s of this.stems) {
      const g = s.gain;
      if (g === 0) continue;
      const [l, r] = s.ch;
      for (let i = 0; i < count; i++) {
        const p = start + i;
        if (p < 0 || p >= l.length) continue;
        const w = weight[i] * g;
        dst0[i] += l[p] * w;
        dst1[i] += r[p] * w;
      }
    }
  }

  // Where to take the next frame from: near `ideal`, shifted so it continues
  // the previous frame's waveform smoothly.
  align(ideal) {
    if (this.prevStart === null || this.speed === 1) return ideal;
    const natural = this.prevStart + HS; // what would follow the last frame seamlessly
    const g = this.guide;
    const len = HS / DEC;
    const nat = Math.floor(natural / DEC);
    let best = 0;
    let bestScore = -Infinity;
    for (let d = -TOL / DEC; d <= TOL / DEC; d++) {
      const c = Math.floor(ideal / DEC) + d;
      let xc = 0;
      let en = 1e-9;
      for (let i = 0; i < len; i++) {
        const a = g[c + i] || 0;
        xc += a * (g[nat + i] || 0);
        en += a * a;
      }
      const score = xc / Math.sqrt(en);
      if (score > bestScore) {
        bestScore = score;
        best = d;
      }
    }
    return Math.floor(ideal / DEC) * DEC + best * DEC;
  }

  synthFrame() {
    // Centre the frame on the song time that should be heard at its centre.
    const ideal = Math.round(this.songAt(this.frameOut + N / 2) - N / 2);
    const start = this.align(ideal);
    const a0 = this.acc[0];
    const a1 = this.acc[1];
    if (this.playing) this.mixInto(a0, a1, start, N, this.win);
    this.prevStart = start;
    // The first HS samples are now complete.
    this.ready[0].set(a0.subarray(0, HS));
    this.ready[1].set(a1.subarray(0, HS));
    a0.copyWithin(0, HS);
    a1.copyWithin(0, HS);
    a0.fill(0, HS);
    a1.fill(0, HS);
    this.readyPos = 0;
    this.frameOut += HS;
  }

  clickAt(o) {
    // Called once per output sample while playing: start a click when song
    // time passes a beat.
    const g = this.grid;
    const s = this.songAt(o);
    const counting = s < this.countEnd;
    const sec = counting ? this.countSec : this.sectionAt(s);
    if (!sec) {
      this.lastBeat = null; // between sections: silent
      return;
    }
    const beat = Math.floor((s - sec.first) / sec.interval);
    const key = sec.index * 1e7 + beat;
    if (this.lastBeat === null) {
      this.lastBeat = key;
      // Starting exactly on a beat counts as that beat.
      if (Math.abs(s - (sec.first + beat * sec.interval)) > 1) return;
    } else if (key === this.lastBeat) return;
    this.lastBeat = key;
    if (!counting && (!this.click.on || s < 0)) return;
    const inBar = ((beat % g.perBar) + g.perBar) % g.perBar;
    const buf = inBar === 0 ? this.clickBuf.accent : this.clickBuf.beat;
    const amp = inBar === 0 || inBar === g.secondary ? 1 : 0.75;
    this.voices.push({ buf, i: 0, amp });
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    const L = out[0];
    const R = out[1] || out[0];
    const n = L.length;
    // Smooth volume changes over one block to avoid zipper noise.
    const v0 = this.volume;
    const v1 = this.volTarget;
    this.volume = v1;
    for (const s of this.stems) s.gain = s.target;
    const c0 = this.click.gain;
    const c1 = this.click.target;
    this.click.gain = c1;

    for (let i = 0; i < n; i++) {
      let l = 0;
      let r = 0;
      if (this.playing) {
        if (this.readyPos >= HS) this.synthFrame();
        const s = this.songAt(this.out);
        if (s >= this.preroll) {
          const v = v0 + ((v1 - v0) * i) / n;
          l = this.ready[0][this.readyPos] * v;
          r = this.ready[1][this.readyPos] * v;
        }
        this.readyPos++;
        if (this.grid) this.clickAt(this.out);
        if (s >= this.length) {
          this.playing = false;
          this.seekTo(this.length);
          this.port.postMessage({ type: "ended" });
        }
      }
      if (this.split) r = 0;
      if (this.voices.length) {
        const cg = c0 + ((c1 - c0) * i) / n;
        for (let k = this.voices.length - 1; k >= 0; k--) {
          const vc = this.voices[k];
          const x = vc.buf[vc.i++] * vc.amp * cg;
          if (!this.split) l += x;
          r += x;
          if (vc.i >= vc.buf.length) this.voices.splice(k, 1);
        }
      }
      L[i] = l;
      if (R !== L) R[i] = r;
      this.out++;
    }
    // Paused: song time stands still while the output clock runs on.
    if (!this.playing) this.baseOut = this.out;
    if (this.playing && ++this.tick % 12 === 0) {
      // Negative during a count-in before the song's start.
      this.port.postMessage({ type: "pos", t: this.songAt(this.out) / sampleRate });
    }
    return true;
  }
}

registerProcessor("practice-processor", PracticeProcessor);
