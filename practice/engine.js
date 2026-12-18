// Main-thread side of the practice audio: owns the AudioContext and the
// worklet (worklet.js), decodes songs and passes settings through.

export class Engine {
  constructor() {
    this.ctx = null;
    this.node = null;
    this.duration = 0;
    this.playing = false;
    this.listeners = { pos: [], ended: [] };
  }

  on(type, cb) {
    this.listeners[type].push(cb);
  }

  async init() {
    if (this.ctx) return;
    // iPhone: play through the silent switch, like a music app.
    if (navigator.audioSession) navigator.audioSession.type = "playback";
    this.ctx = new AudioContext({ latencyHint: "playback" });
    await this.ctx.audioWorklet.addModule(new URL("./worklet.js", import.meta.url));
    this.node = new AudioWorkletNode(this.ctx, "practice-processor", { outputChannelCount: [2] });
    this.node.connect(this.ctx.destination);
    this.node.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === "pos") this.listeners.pos.forEach((cb) => cb(m.t));
      if (m.type === "ended") {
        this.playing = false;
        this.listeners.ended.forEach((cb) => cb());
      }
    };
  }

  // Decode encoded audio (one ArrayBuffer per stem). Returns AudioBuffers.
  async decode(encoded) {
    await this.init();
    return Promise.all(encoded.map((buf) => this.ctx.decodeAudioData(buf)));
  }

  // Hand decoded stems to the worklet. `length` (seconds) is only for a
  // click-only song with no stems.
  load(buffers, grid, length = 0) {
    this.pause();
    const stems = buffers.map((b) => Array.from({ length: Math.min(2, b.numberOfChannels) }, (_, c) => b.getChannelData(c).slice()));
    const transfer = stems.flat().map((a) => a.buffer);
    this.duration = length || Math.max(0, ...buffers.map((b) => b.duration));
    this.node.port.postMessage({ type: "load", stems, length }, transfer);
    this.node.port.postMessage({ type: "grid", grid });
  }

  async play({ countIn = false } = {}) {
    await this.init();
    if (this.ctx.state !== "running") await this.ctx.resume();
    this.playing = true;
    this.node.port.postMessage({ type: "play", countIn });
  }

  pause() {
    if (!this.node) return;
    this.playing = false;
    this.node.port.postMessage({ type: "pause" });
  }

  seek(t) {
    this.node?.port.postMessage({ type: "seek", t: Math.max(0, Math.min(t, this.duration)) });
  }

  // Seconds between the worklet rendering a sample and it reaching the speakers.
  get latency() {
    return this.ctx ? (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0) : 0;
  }

  // Any of: speed (0.5-1.5), volume (0-1), gains ([0-1] per stem), clickOn, clickGain (0-1).
  set(params) {
    this.node?.port.postMessage({ type: "params", ...params });
  }
}

// Peak envelope for drawing a waveform: `buckets` max-abs values, 0..1.
export function peaks(buffers, buckets = 1200) {
  const out = new Float32Array(buckets);
  for (const b of buffers) {
    const step = b.length / buckets;
    for (let c = 0; c < b.numberOfChannels; c++) {
      const d = b.getChannelData(c);
      for (let k = 0; k < buckets; k++) {
        let m = 0;
        const end = Math.min(d.length, Math.floor((k + 1) * step));
        for (let i = Math.floor(k * step); i < end; i += 4) {
          const v = Math.abs(d[i]);
          if (v > m) m = v;
        }
        if (m > out[k]) out[k] = m;
      }
    }
  }
  const max = Math.max(1e-6, ...out);
  return out.map((v) => v / max);
}
