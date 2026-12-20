// Sound: a generative synthwave soundtrack that reacts to what's on screen, plus in-key sound
// effects that land on the music's 16th-note grid. Everything is synthesised with Web Audio, so
// there are no files to download and the sound adapts to tempo, key and intensity.
//
// Signal flow:
//   music voices ─▶ duck (sidechain) ─▶ musicBus ─▶ musicFilter ─┐
//   sfx voices  ─────────────────────────────────▶ sfxBus ──────┼─▶ glue comp ─▶ limiter ─▶ master ─▶ out
//   reverb / delay sends ────────────────────────────────────────┘                              └─▶ recorder tap
//
// Music and effects switch on and off independently; the choice is remembered per browser.

export interface SoundPrefs { music: boolean; sfx: boolean; volume: number }
const PREFS_KEY = "rt-sound";
const BPM = 124;
const SIXTEENTH = 60 / BPM / 4;
const LOOKAHEAD = 0.14;

// A minor: Am – F – C – G, one bar each. Pad voicings are voice-led; bass roots sit low.
const CHORDS = [
  { root: 33, pad: [57, 60, 64, 69], arp: [57, 60, 64, 67, 69, 72] },   // Am(7)
  { root: 29, pad: [57, 60, 65, 69], arp: [53, 57, 60, 64, 65, 69] },   // Fmaj7
  { root: 36, pad: [55, 60, 64, 67], arp: [55, 60, 64, 67, 71, 72] },   // Cmaj7
  { root: 31, pad: [55, 59, 62, 67], arp: [55, 59, 62, 66, 67, 71] },   // G(maj7)
];
// a bright pentatonic ladder for melodic effects (A minor pentatonic over 3 octaves)
const PENTA = [57, 60, 62, 64, 67, 69, 72, 74, 76, 79, 81, 84, 86, 88, 91];
const mtof = (m: number) => 440 * 2 ** ((m - 69) / 12);
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

function loadPrefs(): SoundPrefs {
  try {
    const v = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null");
    if (v && typeof v === "object") return { music: v.music !== false, sfx: v.sfx !== false, volume: clamp(Number(v.volume ?? 0.75), 0, 1) };
  } catch { /* private mode */ }
  return { music: true, sfx: true, volume: 0.75 };
}

type Listener = (p: SoundPrefs, unlocked: boolean) => void;

class SoundEngine {
  prefs = loadPrefs();
  private listeners = new Set<Listener>();
  private ac: AudioContext | null = null;
  private master!: GainNode;
  private musicBus!: GainNode;
  private musicFilter!: BiquadFilterNode;
  private sfxBus!: GainNode;
  private duck!: GainNode;
  private reverb!: GainNode;
  private delay!: GainNode;
  private tap: MediaStreamAudioDestinationNode | null = null;
  private noise!: AudioBuffer;
  private unlocked = false;

  // transport
  private running = false;
  private wantPlay = false;
  private step = 0;
  private nextT = 0;
  private timer = 0;
  private stopTimer = 0;
  // intensity: a base that rises with progress, pushed up by on-screen activity
  private energy = 0;
  private energyT = 0;
  private intensity = 0.45;
  private progressV = 0;
  // effect budget per 16th so bursts of activity stay musical
  private slotT = -1;
  private slotUsed = 0;
  private voices = 0;

  get ready() { return this.unlocked; }

  on(fn: Listener) { this.listeners.add(fn); fn(this.prefs, this.unlocked); return () => this.listeners.delete(fn); }
  private emit() { for (const fn of this.listeners) fn(this.prefs, this.unlocked); }

  set(p: Partial<SoundPrefs>) {
    const prev = this.prefs;
    this.prefs = { ...this.prefs, ...p };
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(this.prefs)); } catch { /* private mode */ }
    if (this.ac) {
      const t = this.ac.currentTime;
      this.master.gain.setTargetAtTime(this.masterLevel(), t, 0.05);
      this.musicBus.gain.setTargetAtTime(this.prefs.music ? 0.9 : 0, t, 0.08);
      this.sfxBus.gain.setTargetAtTime(this.prefs.sfx ? 1 : 0, t, 0.04);
      if (this.prefs.music && !prev.music && this.wantPlay) this.startTransport();
      if (!this.prefs.music && prev.music) this.stopTransport(0.3);
    }
    this.emit();
  }
  private masterLevel() { const v = this.prefs.volume; return v * v * 0.95; }

  /** Must run inside a user gesture the first time (browser autoplay rules). */
  unlock() {
    if (!this.ac) this.build();
    if (this.ac && this.ac.state !== "running") void this.ac.resume();
    if (!this.unlocked) {
      this.unlocked = true;
      if (this.wantPlay && this.prefs.music) this.startTransport();
      this.emit();
    }
  }

  private build() {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ac = new AC({ latencyHint: "interactive" });
    this.ac = ac;
    // white noise shared by every percussive voice
    this.noise = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
    const nd = this.noise.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

    this.master = ac.createGain();
    this.master.gain.value = this.masterLevel();
    const glue = ac.createDynamicsCompressor();
    glue.threshold.value = -16; glue.knee.value = 8; glue.ratio.value = 3.5; glue.attack.value = 0.004; glue.release.value = 0.22;
    const limiter = ac.createDynamicsCompressor();
    limiter.threshold.value = -2.5; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.001; limiter.release.value = 0.08;
    const pre = ac.createGain();
    pre.gain.value = 0.8;
    pre.connect(glue); glue.connect(limiter); limiter.connect(this.master); this.master.connect(ac.destination);

    this.musicFilter = ac.createBiquadFilter();
    this.musicFilter.type = "lowpass"; this.musicFilter.frequency.value = 18000; this.musicFilter.Q.value = 0.7;
    this.musicBus = ac.createGain();
    this.musicBus.gain.value = this.prefs.music ? 0.9 : 0;
    this.duck = ac.createGain();
    this.duck.connect(this.musicBus);
    this.musicBus.connect(this.musicFilter); this.musicFilter.connect(pre);
    this.sfxBus = ac.createGain();
    this.sfxBus.gain.value = this.prefs.sfx ? 1 : 0;
    this.sfxBus.connect(pre);

    // reverb: a generated stereo hall (2.8 s), darkened over its tail
    const conv = ac.createConvolver();
    const len = Math.floor(ac.sampleRate * 2.8);
    const ir = ac.createBuffer(2, len, ac.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const k = 0.6 + 0.38 * t;             // more smoothing later in the tail = darker
        lp = lp * k + (Math.random() * 2 - 1) * (1 - k);
        d[i] = lp * (1 - t) ** 2.4 * (i < 200 ? i / 200 : 1) * 2.2;
      }
    }
    conv.buffer = ir;
    this.reverb = ac.createGain();
    this.reverb.gain.value = 0.55;
    const revHp = ac.createBiquadFilter(); revHp.type = "highpass"; revHp.frequency.value = 220;
    this.reverb.connect(revHp); revHp.connect(conv); conv.connect(pre);

    // ping-pong delay, dotted eighth, filtered so repeats sit behind the dry sound
    this.delay = ac.createGain();
    this.delay.gain.value = 0.5;
    const dl = ac.createDelay(2), dr = ac.createDelay(2);
    dl.delayTime.value = SIXTEENTH * 3; dr.delayTime.value = SIXTEENTH * 3;
    const fb = ac.createGain(); fb.gain.value = 0.38;
    const dlp = ac.createBiquadFilter(); dlp.type = "lowpass"; dlp.frequency.value = 3200;
    const merge = ac.createChannelMerger(2);
    this.delay.connect(dlp); dlp.connect(dl); dl.connect(dr); dr.connect(fb); fb.connect(dlp);
    dl.connect(merge, 0, 0); dr.connect(merge, 0, 1);
    const dOut = ac.createGain(); dOut.gain.value = 0.55;
    merge.connect(dOut); dOut.connect(pre); dOut.connect(this.reverb);

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") this.stopTransport(0.15);
      else if (this.wantPlay) this.startTransport();
    });
  }

  /** A stream of everything you hear, for adding sound to recorded videos. */
  stream(): MediaStream | null {
    if (!this.ac) return null;
    if (!this.tap) { this.tap = this.ac.createMediaStreamDestination(); this.master.connect(this.tap); }
    return this.tap.stream;
  }

  // ------------------------------------------------------------------ transport
  /** Music plays while the timelapse plays. */
  setPlaying(on: boolean) {
    if (on === this.wantPlay) return;
    this.wantPlay = on;
    if (on) this.startTransport(); else this.stopTransport(0.7);
  }
  /** 0..1 position in the timelapse: the groove builds as it goes */
  progress(p: number) { this.progressV = clamp(p, 0, 1); }
  /** activity on screen (commits, files touched…) pushes the energy up */
  pulse(amount: number) {
    this.decayEnergy();
    this.energy = Math.min(60, this.energy + amount);
  }
  private decayEnergy() {
    const now = performance.now();
    if (this.energyT) this.energy *= Math.exp(-(now - this.energyT) / 1600);
    this.energyT = now;
  }

  private startTransport() {
    const ac = this.ac;
    if (!ac || !this.unlocked || !this.prefs.music || document.visibilityState === "hidden") return;
    clearTimeout(this.stopTimer);
    const t = ac.currentTime;
    this.musicFilter.frequency.cancelScheduledValues(t);
    this.musicFilter.frequency.setValueAtTime(Math.max(200, this.musicFilter.frequency.value), t);
    this.musicFilter.frequency.exponentialRampToValueAtTime(18000, t + 0.5);
    this.duck.gain.cancelScheduledValues(t);
    this.duck.gain.setTargetAtTime(1, t, 0.05);
    if (this.running) return;
    this.running = true;
    this.step = 0;
    this.nextT = t + 0.06;
    const tick = () => {
      if (!this.running || !this.ac) return;
      while (this.nextT < this.ac.currentTime + LOOKAHEAD) { this.scheduleStep(this.step, this.nextT); this.step = (this.step + 1) % 64; this.nextT += SIXTEENTH; }
      this.timer = window.setTimeout(tick, 25);
    };
    tick();
  }
  private stopTransport(fade: number) {
    const ac = this.ac;
    if (!ac || !this.running) return;
    const t = ac.currentTime;
    // close the filter as it fades: the track "powers down" instead of cutting out
    this.musicFilter.frequency.cancelScheduledValues(t);
    this.musicFilter.frequency.setValueAtTime(this.musicFilter.frequency.value, t);
    this.musicFilter.frequency.exponentialRampToValueAtTime(220, t + fade);
    this.duck.gain.cancelScheduledValues(t);
    this.duck.gain.setValueAtTime(this.duck.gain.value, t);
    this.duck.gain.linearRampToValueAtTime(0, t + fade);
    clearTimeout(this.stopTimer);
    this.stopTimer = window.setTimeout(() => { this.running = false; clearTimeout(this.timer); }, fade * 1000 + 60);
  }

  /** Next 16th-note boundary (or "now" when the music is off), so effects land on the grid. */
  private grid(): number {
    const ac = this.ac!;
    const now = ac.currentTime + 0.012;
    if (!this.running) return now;
    let t = this.nextT;
    while (t - SIXTEENTH > now) t -= SIXTEENTH;
    return t < now ? t + SIXTEENTH : t;
  }
  private chordAt(t: number) {
    if (!this.running) return CHORDS[0];
    const stepsAhead = Math.round((t - this.nextT) / SIXTEENTH);
    const s = ((this.step + stepsAhead) % 64 + 64) % 64;
    return CHORDS[Math.floor(s / 16)];
  }

  // ------------------------------------------------------------------ the track
  private scheduleStep(s: number, t: number) {
    this.decayEnergy();
    const target = clamp(0.42 + this.progressV * 0.18 + (1 - Math.exp(-this.energy / 9)) * 0.5, 0, 1);
    this.intensity += (target - this.intensity) * 0.08;
    const I = this.intensity;
    const bar = Math.floor(s / 16), pos = s % 16;
    const chord = CHORDS[bar];

    // pad: a held chord per bar
    if (pos === 0) this.pad(t, chord.pad, SIXTEENTH * 16, 0.05 + I * 0.03, 900 + I * 2600);
    // kick: four on the floor once things get going, and it ducks the rest (sidechain pump)
    if (I > 0.3 && pos % 4 === 0) this.kick(t, 0.95);
    // arpeggio: 16ths up and down the chord, brighter with intensity
    const arpIdx = [0, 2, 1, 3, 2, 4, 3, 5, 4, 3, 2, 4, 1, 3, 2, 5][pos];
    if (I > 0.18 || pos % 2 === 0) this.pluck(t, chord.arp[arpIdx % chord.arp.length] + 12, 0.12 + I * 0.06, 1200 + I * 4200, pos % 4 === 0 ? 0.25 : -0.25);
    // bass: offbeat octaves locked to the root
    if (I > 0.42 && pos % 2 === 1) this.bass(t, chord.root + (pos % 4 === 3 ? 12 : 0), SIXTEENTH * 0.9, 0.38);
    if (I > 0.42 && pos === 0) this.bass(t, chord.root, SIXTEENTH * 1.6, 0.3);
    // hats + clap
    if (I > 0.56) {
      this.hat(t, pos % 4 === 2 ? 0.16 : pos % 2 ? 0.05 : 0.09, pos % 4 === 2);
      if (pos === 4 || pos === 12) this.clap(t, 0.42);
    }
    // top line: a lead an octave up when the energy peaks
    if (I > 0.74 && [0, 3, 6, 10, 12, 14].includes(pos)) this.lead(t, chord.arp[(arpIdx + 2) % chord.arp.length] + 24, 0.07);
    // fill into the loop's turnaround
    if (I > 0.5 && bar === 3 && pos >= 12) this.hat(t + SIXTEENTH / 2, 0.06, false);
  }

  // ------------------------------------------------------------------ voices (music)
  private env(g: GainNode, t: number, peak: number, a: number, d: number) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  }
  private out(node: AudioNode, dest: AudioNode, rev = 0, del = 0, pan = 0) {
    const ac = this.ac!;
    let n = node;
    if (pan) { const p = ac.createStereoPanner(); p.pan.value = clamp(pan, -1, 1); n.connect(p); n = p; }
    n.connect(dest);
    if (rev) { const g = ac.createGain(); g.gain.value = rev; n.connect(g); g.connect(this.reverb); }
    if (del) { const g = ac.createGain(); g.gain.value = del; n.connect(g); g.connect(this.delay); }
  }
  private noiseSrc(t: number, dur: number) {
    const src = this.ac!.createBufferSource();
    src.buffer = this.noise;
    src.start(t, Math.random() * 1.2, dur + 0.05);
    return src;
  }

  private kick(t: number, vel: number) {
    const ac = this.ac!;
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(170, t);
    o.frequency.exponentialRampToValueAtTime(48, t + 0.11);
    o.frequency.exponentialRampToValueAtTime(38, t + 0.4);
    this.env(g, t, vel, 0.002, 0.42);
    o.connect(g); this.out(g, this.musicBus);
    o.start(t); o.stop(t + 0.5);
    // beater click
    const n = this.noiseSrc(t, 0.02), hp = ac.createBiquadFilter(), ng = ac.createGain();
    hp.type = "highpass"; hp.frequency.value = 3000;
    this.env(ng, t, 0.18 * vel, 0.001, 0.018);
    n.connect(hp); hp.connect(ng); this.out(ng, this.musicBus);
    // pump everything else
    this.duck.gain.cancelScheduledValues(t);
    this.duck.gain.setValueAtTime(0.32, t);
    this.duck.gain.linearRampToValueAtTime(1, t + SIXTEENTH * 3.2);
  }
  private clap(t: number, vel: number) {
    const ac = this.ac!;
    const bp = ac.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 1400; bp.Q.value = 0.9;
    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, t);
    for (const [dt, a] of [[0, 1], [0.011, 0.8], [0.023, 0.7]] as const) {
      g.gain.setValueAtTime(vel * a, t + dt);
      g.gain.exponentialRampToValueAtTime(vel * a * 0.2, t + dt + 0.01);
    }
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    const n = this.noiseSrc(t, 0.25);
    n.connect(bp); bp.connect(g); this.out(g, this.musicBus, 0.35);
  }
  private hat(t: number, vel: number, open: boolean) {
    const ac = this.ac!;
    const hp = ac.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 7600;
    const pk = ac.createBiquadFilter(); pk.type = "peaking"; pk.frequency.value = 10500; pk.gain.value = 6;
    const g = ac.createGain();
    this.env(g, t, vel, 0.001, open ? 0.22 : 0.045);
    const n = this.noiseSrc(t, open ? 0.3 : 0.06);
    n.connect(hp); hp.connect(pk); pk.connect(g); this.out(g, this.duck, 0.05, 0, open ? -0.2 : 0.2);
  }
  private bass(t: number, note: number, dur: number, vel: number) {
    const ac = this.ac!;
    const f = mtof(note);
    const lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.Q.value = 7;
    const peak = 380 + this.intensity * 1900;
    lp.frequency.setValueAtTime(140, t);
    lp.frequency.exponentialRampToValueAtTime(peak, t + 0.012);
    lp.frequency.exponentialRampToValueAtTime(160, t + dur);
    const g = ac.createGain();
    this.env(g, t, vel, 0.004, dur);
    for (const det of [-6, 7]) {
      const o = ac.createOscillator(); o.type = "sawtooth"; o.frequency.value = f; o.detune.value = det;
      o.connect(lp); o.start(t); o.stop(t + dur + 0.05);
    }
    const sub = ac.createOscillator(), sg = ac.createGain();
    sub.type = "sine"; sub.frequency.value = f / 2; sg.gain.value = 0.9;
    sub.connect(sg); sg.connect(g); sub.start(t); sub.stop(t + dur + 0.05);
    lp.connect(g); this.out(g, this.duck);
  }
  private pad(t: number, notes: number[], dur: number, vel: number, cutoff: number) {
    const ac = this.ac!;
    const lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.Q.value = 1.2;
    lp.frequency.setValueAtTime(cutoff * 0.5, t);
    lp.frequency.linearRampToValueAtTime(cutoff, t + dur * 0.5);
    lp.frequency.linearRampToValueAtTime(cutoff * 0.6, t + dur);
    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vel, t + 0.35);
    g.gain.setValueAtTime(vel, t + dur - 0.1);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.9);
    for (const n of notes) for (const det of [-11, 0, 12]) {
      const o = ac.createOscillator(); o.type = "sawtooth"; o.frequency.value = mtof(n); o.detune.value = det + (Math.random() - 0.5) * 4;
      o.connect(lp); o.start(t); o.stop(t + dur + 1);
    }
    lp.connect(g); this.out(g, this.duck, 0.5);
  }
  private pluck(t: number, note: number, vel: number, bright: number, pan: number) {
    const ac = this.ac!;
    const lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.Q.value = 4;
    lp.frequency.setValueAtTime(bright, t);
    lp.frequency.exponentialRampToValueAtTime(320, t + 0.18);
    const g = ac.createGain();
    this.env(g, t, vel, 0.002, 0.24);
    for (const [type, det] of [["square", 0], ["sawtooth", 9]] as const) {
      const o = ac.createOscillator(); o.type = type; o.frequency.value = mtof(note); o.detune.value = det;
      o.connect(lp); o.start(t); o.stop(t + 0.3);
    }
    lp.connect(g); this.out(g, this.duck, 0.12, 0.3, pan);
  }
  private lead(t: number, note: number, vel: number) {
    const ac = this.ac!;
    const lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.Q.value = 2; lp.frequency.value = 5200;
    const g = ac.createGain();
    this.env(g, t, vel, 0.006, 0.34);
    for (const det of [-14, -5, 5, 14]) {
      const o = ac.createOscillator(); o.type = "sawtooth"; o.frequency.value = mtof(note); o.detune.value = det;
      o.connect(lp); o.start(t); o.stop(t + 0.42);
    }
    lp.connect(g); this.out(g, this.duck, 0.25, 0.35, (Math.random() - 0.5) * 0.6);
  }

  // ------------------------------------------------------------------ voices (effects)
  private can(cost = 1) {
    if (!this.ac || !this.unlocked || !this.prefs.sfx || this.ac.state !== "running") return false;
    if (this.voices > 40) return false;
    this.voices += cost;
    setTimeout(() => { this.voices -= cost; }, 900);
    return true;
  }
  /** at most `n` effect notes per 16th note */
  private budget(t: number, n = 3) {
    if (Math.abs(t - this.slotT) > 0.001) { this.slotT = t; this.slotUsed = 0; }
    if (this.slotUsed >= n) return false;
    this.slotUsed++;
    return true;
  }

  /** glassy FM bell: the signature "something happened" sound */
  private bell(t: number, note: number, vel: number, pan = 0, decay = 1.3, ratio = 3.5) {
    const ac = this.ac!;
    const f = mtof(note);
    const car = ac.createOscillator(), mod = ac.createOscillator(), mg = ac.createGain(), g = ac.createGain();
    car.type = "sine"; mod.type = "sine";
    car.frequency.value = f; mod.frequency.value = f * ratio;
    mg.gain.setValueAtTime(f * 2.2 * vel + 40, t);
    mg.gain.exponentialRampToValueAtTime(f * 0.05 + 1, t + decay * 0.6);
    mod.connect(mg); mg.connect(car.frequency);
    this.env(g, t, vel * 0.32, 0.002, decay);
    // a soft octave partial for body
    const o2 = ac.createOscillator(), g2 = ac.createGain();
    o2.type = "sine"; o2.frequency.value = f * 2; this.env(g2, t, vel * 0.07, 0.002, decay * 0.5);
    o2.connect(g2); g2.connect(g);
    car.connect(g);
    this.out(g, this.sfxBus, 0.32, 0.12, pan);
    for (const o of [car, mod, o2]) { o.start(t); o.stop(t + decay + 0.1); }
  }
  /** woody marimba tick */
  private tick(t: number, note: number, vel: number, pan = 0) {
    const ac = this.ac!;
    const f = mtof(note);
    const g = ac.createGain();
    this.env(g, t, vel * 0.3, 0.001, 0.22);
    for (const [mul, a] of [[1, 1], [3.98, 0.25], [9.2, 0.06]] as const) {
      const o = ac.createOscillator(), og = ac.createGain();
      o.type = "sine"; o.frequency.value = f * mul; og.gain.value = a;
      o.connect(og); og.connect(g); o.start(t); o.stop(t + 0.3);
    }
    this.out(g, this.sfxBus, 0.12, 0, pan);
  }
  /** falling laser for deletions */
  private zap(t: number, vel: number, pan = 0) {
    const ac = this.ac!;
    const o = ac.createOscillator(), bp = ac.createBiquadFilter(), g = ac.createGain();
    o.type = "sawtooth";
    o.frequency.setValueAtTime(1400, t);
    o.frequency.exponentialRampToValueAtTime(90, t + 0.28);
    bp.type = "bandpass"; bp.Q.value = 3;
    bp.frequency.setValueAtTime(2600, t); bp.frequency.exponentialRampToValueAtTime(300, t + 0.28);
    this.env(g, t, vel * 0.22, 0.003, 0.3);
    o.connect(bp); bp.connect(g); this.out(g, this.sfxBus, 0.2, 0.25, pan);
    o.start(t); o.stop(t + 0.35);
  }
  private sub(t: number, vel: number, from = 110, to = 32, dur = 1.1) {
    const ac = this.ac!;
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(from, t); o.frequency.exponentialRampToValueAtTime(to, t + dur * 0.8);
    this.env(g, t, vel, 0.004, dur);
    o.connect(g); this.out(g, this.sfxBus);
    o.start(t); o.stop(t + dur + 0.1);
  }
  private sweep(t: number, dur: number, vel: number, up: boolean, pan = 0) {
    const ac = this.ac!;
    const n = this.noiseSrc(t, dur), bp = ac.createBiquadFilter(), g = ac.createGain(), p = ac.createStereoPanner();
    bp.type = "bandpass"; bp.Q.value = 1.8;
    const [a, b] = up ? [300, 6500] : [6000, 250];
    bp.frequency.setValueAtTime(a, t); bp.frequency.exponentialRampToValueAtTime(b, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vel, t + dur * (up ? 0.85 : 0.2));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    p.pan.setValueAtTime(clamp(pan - 0.6, -1, 1), t); p.pan.linearRampToValueAtTime(clamp(pan + 0.6, -1, 1), t + dur);
    n.connect(bp); bp.connect(g); g.connect(p); this.out(p, this.sfxBus, 0.3);
  }
  private crash(t: number, vel: number, decay = 2.2) {
    const ac = this.ac!;
    const n = this.noiseSrc(t, decay + 0.2), hp = ac.createBiquadFilter(), pk = ac.createBiquadFilter(), g = ac.createGain();
    hp.type = "highpass"; hp.frequency.value = 4800;
    pk.type = "peaking"; pk.frequency.value = 7200; pk.Q.value = 1.2; pk.gain.value = 3;
    this.env(g, t, vel, 0.002, decay);
    n.connect(hp); hp.connect(pk); pk.connect(g); this.out(g, this.sfxBus, 0.45);
  }
  private stab(t: number, notes: number[], vel: number, dur = 0.7) {
    const ac = this.ac!;
    const lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.Q.value = 1;
    lp.frequency.setValueAtTime(7000, t); lp.frequency.exponentialRampToValueAtTime(900, t + dur);
    const g = ac.createGain();
    this.env(g, t, vel, 0.004, dur);
    for (const nn of notes) for (const det of [-12, 0, 12]) {
      const o = ac.createOscillator(); o.type = "sawtooth"; o.frequency.value = mtof(nn); o.detune.value = det;
      o.connect(lp); o.start(t); o.stop(t + dur + 0.1);
    }
    lp.connect(g); this.out(g, this.sfxBus, 0.5, 0.25);
  }

  // ------------------------------------------------------------------ public effects
  /** a repo committed: each repo has its own note in the current chord */
  commit(slot: number, count: number, pan = 0) {
    this.pulse(Math.min(8, count));
    if (!this.can()) return;
    const t = this.grid();
    if (!this.budget(t)) return;
    const ch = this.chordAt(t).arp;
    const s = slot < 0 ? 7 : slot;
    const note = ch[s % ch.length] + 12 + (s >= ch.length ? 12 : 0);
    this.bell(t, note, clamp(0.35 + Math.log2(1 + count) * 0.16, 0, 1), pan, 0.9 + Math.min(1, count / 8));
    if (count >= 6) this.bell(t + SIXTEENTH, note + 12, 0.4, -pan, 0.8);
  }
  /** a new repo appears */
  birth(slot: number, pan = 0) {
    this.pulse(10);
    if (!this.can(4)) return;
    const t = this.grid();
    const ch = this.chordAt(t);
    this.sub(t, 0.75);
    this.sweep(Math.max(this.ac!.currentTime, t - 0.35), 0.38, 0.22, true, pan);
    const base = ch.pad[0] + 12 + ((slot < 0 ? 0 : slot) % 3) * 2;
    [0, 7, 12, 16].forEach((iv, i) => this.bell(t + i * 0.045, base + iv, 0.55 - i * 0.06, pan + (i - 1.5) * 0.25, 1.8, 3.5));
  }
  /** a headline milestone (level 1 small .. 3 huge) */
  milestone(level: number) {
    this.pulse(18 * level);
    if (!this.can(6)) return;
    const t = this.grid();
    const ch = this.chordAt(t);
    if (level >= 2) this.crash(t, 0.1 + level * 0.05, level >= 3 ? 2.2 : 1.2);
    this.sub(t, 0.6 + level * 0.12, 120, 30, 1.4);
    this.stab(t, ch.pad.map((n) => n + 12), 0.1 + level * 0.03, 0.5 + level * 0.25);
    const notes = level >= 3 ? 8 : level === 2 ? 6 : 4;
    const start = PENTA.indexOf(ch.arp[0] + 12) >= 0 ? PENTA.indexOf(ch.arp[0] + 12) : 3;
    for (let i = 0; i < notes; i++) this.bell(t + (i + 1) * SIXTEENTH * 0.5, PENTA[Math.min(PENTA.length - 1, start + i)], 0.5, (i / notes - 0.5) * 1.2, 1.2);
  }
  /** one repo passes another */
  overtake(leader: boolean, pan = 0) {
    this.pulse(6);
    if (!this.can(2)) return;
    const t = this.grid();
    const ch = this.chordAt(t);
    this.sweep(t, 0.42, 0.16, true, pan);
    this.bell(t + SIXTEENTH, ch.arp[2] + 12, 0.5, pan, 1.1);
    this.bell(t + SIXTEENTH * 2, ch.arp[2] + 19, 0.55, pan, 1.4);
    if (leader) { this.bell(t + SIXTEENTH * 3, ch.arp[2] + 24, 0.6, 0, 1.8); this.crash(t + SIXTEENTH * 3, 0.08, 1); }
  }
  /** a personal best (record day / streak) */
  fanfare(n: number) {
    this.pulse(8);
    if (!this.can(2)) return;
    const t = this.grid();
    const k = clamp(Math.round(n), 3, 8);
    for (let i = 0; i < k; i++) this.tick(t + i * SIXTEENTH * 0.5, PENTA[3 + i], 0.6, (i / k - 0.5));
    this.bell(t + k * SIXTEENTH * 0.5, PENTA[3 + k] + 12, 0.5, 0, 1.6);
  }
  /** the playhead reached the end */
  finale() {
    this.pulse(40);
    if (!this.can(8)) return;
    const ac = this.ac!;
    const t = ac.currentTime + 0.03;
    this.crash(t, 0.35);
    this.sub(t, 0.95, 140, 28, 2);
    this.stab(t, [60, 64, 67, 72, 76], 0.16, 2.2); // C major: home, bright
    [72, 76, 79, 84, 88, 91, 96].forEach((n, i) => this.bell(t + 0.08 + i * 0.07, n, 0.55 - i * 0.04, (i % 2 ? 1 : -1) * 0.5, 2.4));
    this.sweep(t, 1.4, 0.2, false);
  }
  // Evolution: files sprouting, changing and dying, played as a strum of the current chord.
  files(add: number, mod: number, del: number, pan = 0) {
    this.pulse(Math.min(14, add * 0.8 + mod * 0.3 + del * 0.5));
    if (!this.can()) return;
    const t = this.grid();
    if (!this.budget(t, 4)) return;
    const ch = this.chordAt(t).arp;
    const nAdd = Math.min(4, add);
    for (let i = 0; i < nAdd; i++) this.bell(t + i * 0.028, ch[(i * 2) % ch.length] + 24, 0.32 + Math.min(0.3, add / 40), pan + (i - nAdd / 2) * 0.2, 0.9, 2.0);
    if (mod) this.tick(t + (nAdd ? SIXTEENTH * 0.5 : 0), ch[1] + 12 + (mod > 6 ? 12 : 0), 0.4 + Math.min(0.4, mod / 30), -pan);
    if (mod > 10) this.tick(t + SIXTEENTH, ch[3] + 12, 0.35, pan);
    if (del) this.zap(t + (nAdd || mod ? SIXTEENTH : 0), 0.4 + Math.min(0.5, del / 12), pan);
  }
  /** quiet interface sounds */
  ui(kind: "tab" | "on" | "off" | "click") {
    if (!this.ac || !this.unlocked || !this.prefs.sfx || this.ac.state !== "running") return;
    const t = this.ac.currentTime + 0.005;
    if (kind === "tab") { this.sweep(t, 0.22, 0.06, true); this.bell(t + 0.05, 81, 0.25, 0, 0.5, 2); }
    else if (kind === "on") { this.tick(t, 76, 0.45); this.tick(t + 0.07, 83, 0.45); }
    else if (kind === "off") { this.tick(t, 83, 0.35); this.tick(t + 0.07, 76, 0.35); }
    else this.tick(t, 88, 0.22);
  }
}

export const sound = new SoundEngine();
if (import.meta.env.DEV) (window as unknown as { __sound: SoundEngine }).__sound = sound;
