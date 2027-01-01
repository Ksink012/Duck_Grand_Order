import { usePresentationStore } from '../stores/presentation';

interface AudioHost {
  webkitAudioContext?: typeof AudioContext;
  AudioContext?: typeof AudioContext;
}
type Wave = Exclude<OscillatorType, 'custom'> | 'brass' | 'organ' | 'string' | 'reed';
type Filter = [BiquadFilterType, number, number, number];
interface LayerOptions {
  attack?: number; body?: number; drive?: boolean; filter?: Filter | null;
  pan?: number; toPan?: number; target?: AudioParam; offset?: number;
  wave?: Wave; to?: number; glide?: number; type?: BiquadFilterType; q?: number; pink?: boolean;
}
interface CueOptions {
  color?: string; dmg?: number; dmgType?: string | boolean; absorbed?: number; hr?: boolean | string;
  [name: string]: unknown;
}
type Render = (cue: Cue, options: CueOptions) => void;
type Voice = { source: AudioScheduledSourceNode; start: number; end: number };
type Mixer = ReturnType<typeof createMixer>;

const ENABLED = 'dgoSfxEnabled';
const VOLUME = 'dgoSfxVolume';
const MAX_VOICES = 18;
const random = (min: number, max: number) => min + Math.random() * (max - min);
const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x));
const noop = () => {};

function read(key: string) {
  try { return window.localStorage.getItem(key); } catch (_) { return null; }
}

function write(key: string, value: boolean | number) {
  try { window.localStorage.setItem(key, String(value)); } catch (_) { /* private browsing */ }
}

const savedLevel = read(VOLUME);
let volume = savedLevel != null && String(savedLevel).trim() && Number.isFinite(+savedLevel)
  ? clamp(+savedLevel, 0, 1) : 0.65;
let enabled = !['false', '0'].includes(read(ENABLED) ?? '');
let mix: Mixer | undefined;
usePresentationStore.setState({ sfxEnabled: enabled, sfxVolume: volume });

// One bank per context. Random offsets keep successive flicks and rolls independent.
function noiseBank(ctx: AudioContext) {
  const size = Math.ceil(ctx.sampleRate * 2);
  const white = ctx.createBuffer(1, size, ctx.sampleRate);
  const pink = ctx.createBuffer(1, size, ctx.sampleRate);
  const w = white.getChannelData(0), p = pink.getChannelData(0);
  // Voss-McCartney pink noise: update one octave per sample.
  const rows = new Float32Array(12);
  let sum = 0;
  for (let i = 0; i < size; i++) {
    const n = i + 1;
    const row = 31 - Math.clz32(n & -n);
    if (row < rows.length) {
      sum -= rows[row];
      rows[row] = random(-1, 1);
      sum += rows[row];
    }
    w[i] = random(-1, 1);
    p[i] = (sum + w[i]) * 0.115;
  }
  return { white, pink };
}

function chamber(ctx: AudioContext) {
  const rate = ctx.sampleRate;
  const length = Math.floor(rate * 0.82);
  const ir = ctx.createBuffer(2, length, rate);
  for (let side = 0; side < 2; side++) {
    const data = ir.getChannelData(side);
    // Darken the diffuse field over time and keep bass out of the tail.
    let low = 0, bass = 0, energy = 0;
    const start = Math.floor(rate * 0.027);
    for (let i = start; i < length; i++) {
      const u = (i - start) / (length - start);
      low += (random(-1, 1) - low) * (0.48 - 0.37 * u);
      bass += (low - bass) * 0.035;
      const v = (low - bass) * (1 - u) ** 4 * Math.min(1, u * 55);
      data[i] = v;
      energy += v * v;
    }
    // Calibrate the diffuse field independently of the hardware sample rate.
    const scale = 0.58 / Math.sqrt(energy || 1);
    for (let i = start; i < length; i++) data[i] *= scale;
    [0.013, 0.023, 0.038, 0.057].forEach((t, i) => {
      const offset = side * (i % 2 ? -0.003 : 0.002);
      data[Math.floor((t + offset) * rate)] += 0.23 * (-0.78) ** i;
    });
  }
  const room = ctx.createConvolver();
  room.normalize = false;
  room.buffer = ir;
  return room;
}

function createMixer(ctx: AudioContext) {
  const master = ctx.createGain();
  master.gain.value = volume;
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -14;
  compressor.knee.value = 12;
  compressor.ratio.value = 8;
  compressor.attack.value = 0.002;
  compressor.release.value = 0.18;
  master.connect(compressor);
  compressor.connect(ctx.destination);
  const room = chamber(ctx);
  room.connect(master);

  // Sine-series timbres, with the zero-frequency coefficient left empty.
  const waves: Record<string, PeriodicWave> = {};
  if (ctx.createPeriodicWave) {
    const spectra = {
      brass: [1, .82, .55, .34, .41, .32, .17, .09, .13, .06, .04, .02],
      organ: [1, .45, .12, .26, .03, .07, 0, .09],
      string: [1, .32, .2, .11, .06, .05, .02],
      reed: [1, .07, .32, .04, .1, 0, .04]
    };
    for (const [name, spectrum] of Object.entries(spectra)) {
      const sine = Float32Array.of(0, ...spectrum);
      waves[name] = ctx.createPeriodicWave(new Float32Array(sine.length), sine);
    }
  }
  const drive = Float32Array.from({ length: 513 }, (_, i) => Math.tanh((i - 256) / 64));
  return { ctx, master, room, waves, drive, noise: noiseBank(ctx), voices: new Set<Voice>(), last: new Map<string, number>() };
}

function unlock() {
  if (!enabled) return;
  try {
    if (!mix || mix.ctx.state === 'closed') {
      const host: AudioHost = typeof window === 'undefined' ? {} : window;
      const Audio = host.AudioContext || host.webkitAudioContext;
      if (!Audio) return;
      const ctx = new Audio();
      try { mix = createMixer(ctx); }
      catch (_) {
        if (ctx.close) Promise.resolve(ctx.close()).catch(noop);
        return;
      }
    }
    const ctx = mix.ctx;
    if (ctx.state !== 'running' && ctx.resume) return Promise.resolve(ctx.resume()).catch(noop);
  } catch (_) { /* Audio may be unavailable or blocked by the embedding document. */ }
}

function updateLevel() {
  if (!mix || mix.ctx.state === 'closed') return;
  const gain = mix.master.gain;
  const target = enabled ? volume : 0;
  if (gain.setTargetAtTime) gain.setTargetAtTime(target, mix.ctx.currentTime, target ? .014 : .006);
  else gain.value = target;
}

function setVolume(value: number) {
  const n = Number(value);
  if (Number.isNaN(n)) return;
  volume = clamp(n, 0, 1);
  write(VOLUME, volume);
  usePresentationStore.getState().setSfxVolume(volume);
  updateLevel();
}

function setEnabled(value: boolean) {
  enabled = !!value;
  write(ENABLED, enabled);
  usePresentationStore.getState().setSfxEnabled(enabled);
  if (enabled) unlock();
  updateLevel();
  if (!enabled && mix) {
    // Let the gain ramp finish, but cancel the rest of any queued fanfare.
    const end = mix.ctx.currentTime + .036;
    for (const voice of mix.voices) {
      if (voice.end > end) {
        try { voice.source.stop(end); } catch (_) { /* already ended */ }
        voice.end = end;
        if (voice.start >= end) mix.voices.delete(voice);
      }
    }
    mix.last.clear();
  }
}

// Bound actual simultaneous sources, including delayed notes and FM modulators.
// Count only overlapping intervals so rapid non-overlapping rolls still fit.
function hasSpace(mix: Mixer, start: number, end: number) {
  if (mix.voices.size < MAX_VOICES) return true;
  let count = 0;
  const changes = [];
  for (const voice of mix.voices) {
    if (voice.end <= start || voice.start >= end) continue;
    if (voice.start <= start) count++;
    else changes.push([voice.start, 1]);
    changes.push([voice.end, -1]);
  }
  if (count >= MAX_VOICES) return false;
  changes.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (const [, delta] of changes) {
    count += delta;
    if (count >= MAX_VOICES) return false;
  }
  return true;
}

// Times are seconds relative to a single audio-clock origin for the entire cue.
// The attack and shoulder shape the transient separately from the dying tail.
class Cue {
  private readonly ctx: AudioContext;
  private active = 0;
  private send?: GainNode;

  constructor(private mix: Mixer, private time: number, private wet: number) {
    this.ctx = mix.ctx;
  }

  private layer<T extends OscillatorNode | AudioBufferSourceNode>(
    delay: number, duration: number, level: number, opt: LayerOptions,
    makeSource: (start: number, end: number) => T,
  ): T | undefined {
    const mix = this.mix;
    const ctx = this.ctx;
    const start = this.time + delay, end = start + duration;
    if (!hasSpace(mix, start, end)) return;
    const source = makeSource(start, end);
    const amp = ctx.createGain();
    const peak = start + Math.min(opt.attack || .002, duration * .8);
    const shoulder = peak + (end - peak) * (opt.body || .16);
    amp.gain.setValueAtTime(0, start);
    amp.gain.linearRampToValueAtTime(level, peak);
    amp.gain.linearRampToValueAtTime(level * .58, shoulder);
    amp.gain.exponentialRampToValueAtTime(level * .001, end - .001);
    amp.gain.linearRampToValueAtTime(0, end);
    let tail: AudioNode = source;
    if (opt.drive && ctx.createWaveShaper) {
      const shaper = ctx.createWaveShaper();
      shaper.curve = mix.drive;
      tail.connect(shaper);
      tail = shaper;
    }
    if (opt.filter) {
      const [type, from, to, q] = opt.filter;
      const filter = ctx.createBiquadFilter();
      filter.type = type;
      filter.Q.value = q;
      filter.frequency.setValueAtTime(Math.min(from, ctx.sampleRate * .47), start);
      filter.frequency.exponentialRampToValueAtTime(Math.min(to, ctx.sampleRate * .47), end);
      tail.connect(filter);
      tail = filter;
    }
    tail.connect(amp);
    tail = amp;
    if (opt.target) {
      amp.connect(opt.target); // FM depth in Hz
    } else {
      if (ctx.createStereoPanner && (opt.pan || opt.toPan)) {
        const panner = ctx.createStereoPanner();
        panner.pan.setValueAtTime(opt.pan || 0, start);
        if (opt.toPan != null) panner.pan.linearRampToValueAtTime(opt.toPan, end);
        amp.connect(panner);
        tail = panner;
      }
      tail.connect(mix.master);
      if (this.wet) {
        if (!this.send) {
          this.send = ctx.createGain();
          this.send.gain.value = this.wet;
          this.send.connect(mix.room);
        }
        tail.connect(this.send);
      }
    }
    const voices = mix.voices;
    const voice = { source, start, end };
    source.onended = () => {
      voices.delete(voice);
      source.disconnect();
      tail.disconnect();
      if (--this.active === 0 && this.send) this.send.disconnect();
    };
    if (opt.offset != null && 'buffer' in source) source.start(start, opt.offset);
    else source.start(start);
    source.stop(end);
    this.active++;
    voices.add(voice);
    return source;
  }

  tone(at: number, hz: number, duration: number, level: number, opt: LayerOptions = {}) {
    const mix = this.mix;
    return this.layer(at, duration, level, opt, start => {
      const osc = this.ctx.createOscillator();
      const wave = opt.wave || 'sine';
      if (mix.waves[wave] && osc.setPeriodicWave) osc.setPeriodicWave(mix.waves[wave]);
      else osc.type = (wave === 'sine' || wave === 'triangle' || wave === 'sawtooth' || wave === 'square') ? wave : 'triangle';
      osc.frequency.setValueAtTime(hz, start);
      if (opt.to) osc.frequency.exponentialRampToValueAtTime(opt.to, start + (opt.glide || duration));
      return osc;
    });
  }

  noise(at: number, from: number, to: number, duration: number, level: number, opt: LayerOptions = {}) {
    const mix = this.mix;
    const filter: Filter = [opt.type || 'bandpass', from, to, opt.q == null ? .85 : opt.q];
    const offset = Math.random() * (2 - duration);
    this.layer(at, duration, level, { ...opt, filter, offset }, () => {
      const source = this.ctx.createBufferSource();
      source.buffer = opt.pink ? mix.noise.pink : mix.noise.white;
      return source;
    });
  }

  // A sharp contact, the vibrating skin, then the resonance of the drum shell.
  drum(at: number, hz: number, duration: number, level: number) {
    this.tone(at, hz * 2.9, duration, level, { to: hz, glide: .055, attack: .003, body: .23 });
    this.tone(at + .004, hz * 2.16, duration * .56, level * .44, { to: hz * 1.52, glide: .08, wave: 'string' });
    this.noise(at, 1450, 170, .12, level * 1.55, { pink: true, q: .6 });
  }

  bell(at: number, hz: number, duration: number, level: number, pan = 0) {
    this.tone(at, hz, duration, level, { wave: 'string', pan, body: .26 });
    this.tone(at, hz * 2.013, duration * .58, level * .34, { pan: -pan });
    this.tone(at, hz * 4.17, duration * .21, level * .15, { pan });
  }

  // Inharmonic flexural modes and a short, initially wide FM sideband cluster.
  steel(at: number, hz: number, duration: number, level: number) {
    const blade = this.tone(at, hz, duration, level, { body: .22 });
    if (!blade) return;
    this.tone(at, hz * 1.414, .094, hz * 2.8, { target: blade.frequency, attack: .001 });
    this.noise(at, 8700, 1900, .085, level * 3.6, { attack: .001, q: .55 });
    this.tone(at, hz * 1.486, duration * .78, level * .7, { pan: -.24 });
    this.tone(at + .002, hz * 2.713, duration * .5, level * .44, { pan: .24 });
    this.tone(at, hz * 4.106, duration * .24, level * .26);
  }

  // Stagger players and scoop into pitch. Brass opens up as the attack blooms.
  chord(at: number, notes: number[], duration: number, level: number, wave: Wave = 'organ', spread = .012) {
    notes.forEach((hz, i) => {
      const brass = wave === 'brass';
      const pitch = hz * random(.998, 1.002);
      this.tone(at + i * spread, pitch * (brass ? .953 : .996), duration, level / (1 + i * .18), {
        wave, to: pitch, glide: brass ? .058 : .115,
        attack: brass ? .034 : .062, body: .51,
        pan: i % 2 ? .29 : -.29,
        filter: brass ? ['lowpass', 960, 4800, 1] : null
      });
    });
  }

  glitter(at: number, notes: number[], spacing: number, level: number, duration = .42) {
    notes.forEach((hz, i) => {
      this.tone(at + i * spacing, hz, duration, level * (1 - .55 * i / notes.length), {
        wave: 'string', attack: .006, pan: i % 2 ? .45 : -.45
      });
    });
  }
}

// Each score has a room send, a dry performance and an optional cooldown in ms.
const scores = new Map<string, { wet: number; render: Render; cooldown: number }>();
function define(name: string, wet: number, render: Render, cooldown = 30) {
  scores.set(name, { wet, render, cooldown });
}

// Tabletop and cards. Keep the paper close and dry, with just a little pitch
// variation in the points of contact to avoid a loop when moving across a hand.
function snap(s: Cue, at: number, level: number, pitch = 1) {
  s.noise(at, 6800, 2100, .039, level, { attack: .001, q: .58 });
  s.tone(at, 1260 * pitch, .046, level * .38, { wave: 'triangle', to: 590 * pitch, glide: .024 });
  s.noise(at + .012, 2300, 540, .056, level * .58);
}

define('uiClick', 0, s => {
  const f = random(680, 745);
  s.tone(0, f, .047, .113, { wave: 'string', to: f * .73, glide: .018, attack: .001 });
  s.noise(0, 4400, 1700, .024, .24, { q: .56, attack: .001 });
  s.tone(.006, f * 2.49, .028, .036);
});

define('cardHover', 0, s => {
  s.noise(0, random(1850, 2350), 6500, .081, .048, { attack: .019, body: .32, pan: -.12, toPan: .14 });
  s.noise(.022, 3250, 1200, .058, .036, { pink: true });
}, 55);

define('cardSelect', .065, s => {
  s.noise(0, 1500, 5800, .068, .21, { attack: .022 });
  snap(s, .032, .21, random(1.05, 1.2));
  s.bell(.045, 880, .27, .05, .12);
});

define('cardPlay', .035, s => {
  s.noise(0, 7200, 490, .193, .35, { q: .56, attack: .033, body: .32, pan: -.35, toPan: .32 });
  snap(s, .073, .47, random(.83, .92));
  s.tone(.075, 346, .116, .13, { to: 122, glide: .042, wave: 'triangle' });
});

define('draw', 0, s => {
  s.noise(0, 870, 5900, .162, .29, { attack: .024, body: .57, pan: .42, toPan: -.27 });
  s.noise(.019, 3700, 1700, .12, .12, { q: 2.6, body: .44 });
  snap(s, .109, .22, random(1.2, 1.36));
});

define('submit', .075, s => {
  s.drum(0, 94, .225, .22);
  s.noise(.01, 5400, 1500, .041, .27);
  s.tone(.013, 1175, .093, .061, { wave: 'string' });
});

define('discard', 0, s => {
  s.noise(0, 2800, 490, .15, .22, { pink: true, attack: .042, body: .38 });
  s.noise(.081, 3200, 940, .098, .16, { q: .5 });
  s.tone(.084, 258, .079, .087, { to: 164, wave: 'triangle' });
  s.noise(.122, 2450, 800, .056, .106);
});

define('error', .025, s => {
  [0, .122].forEach((at, i) => {
    s.tone(at, i ? 122 : 146.83, .128, .15, {
      wave: 'reed', to: i ? 94 : 123, attack: .007, body: .52
    });
    s.noise(at, 490, 160, .094, .33, { pink: true });
  });
}, 160);

// Movement and map actions.
define('move', .048, s => {
  s.noise(0, 1700, 330, .213, .36, { pink: true, attack: .049, body: .39, pan: -.3, toPan: .18 });
  s.tone(.085, random(174, 203), .164, .165, { to: 77, glide: .052, wave: 'triangle' });
  s.noise(.088, 950, 155, .142, .44, { q: .5, pink: true });
  s.noise(.13, 3900, 1300, .067, .095);
});

define('moveChain', .185, s => {
  s.noise(0, 340, 2800, .3, .42, { attack: .07, body: .45, pan: -.5, toPan: .52, pink: true });
  s.tone(.032, 408, .37, .082, { to: 197, wave: 'triangle', attack: .078 });
  [.014, .061, .092, .161, .191].forEach((at, i) => {
    const f = random(1130, 1670);
    s.tone(at, f, .105, .052, { pan: i * .18 - .36 });
    s.tone(at, f * 2.36, .063, .029);
    s.noise(at, 6100, 2700, .044, .15);
  });
});

define('moveFlee', .113, s => {
  s.noise(0, 5400, 145, .43, .39, { q: .62, attack: .052, body: .43, pan: .59, toPan: -.65 });
  s.noise(.045, 1820, 114, .395, .48, { pink: true, q: 1.6, attack: .07 });
  s.tone(.014, 570, .31, .071, { to: 81, wave: 'triangle', attack: .061, pan: .3, toPan: -.48 });
});

define('scout', .215, s => {
  s.tone(0, 880, .46, .098, { to: 1318.51, glide: .039, attack: .01 });
  s.noise(0, 1600, 6800, .18, .099, { attack: .028 });
  s.tone(.048, 2643, .39, .033, { pan: .28 });
  s.tone(.192, 1318.51, .44, .046, { pan: -.32 });
  s.glitter(.258, [1975.53, 2637.02, 3951.07], .047, .026);
});

define('build', .145, s => {
  s.drum(0, 72, .307, .27);
  s.noise(.003, 2100, 290, .162, .45, { q: .47 });
  s.tone(.033, 327, .128, .083, { wave: 'triangle', to: 293.66 });
  s.bell(.069, 440, .72, .11);
  s.tone(.071, 782, .43, .049, { pan: -.17 });
});

define('destroy', .195, s => {
  s.drum(.026, 45, .76, .355);
  s.noise(0, 2600, 140, .37, .65, { q: .48, body: .37, pink: true });
  s.noise(.069, 630, 78, .77, .61, { pink: true, attack: .08, body: .32 });
  [.074, .14, .19, .273, .327, .439].forEach((at, i) => {
    const pan = random(-.6, .6);
    s.noise(at, random(840, 4000), 325, .12, .35 - .042 * i, { pan });
    s.tone(at, random(160, 410), .115, .095 - .012 * i, { wave: 'triangle', to: 77, pan });
  });
});

// 扰动：纸烧起来，噼啪作响；再从火里凝成新的一组
define('burn', .12, s => {
  s.noise(0, 240, 1500, 1.85, .5, { pink: true, attack: .5, body: .55 });
  s.noise(.1, 5200, 2600, 1.6, .07, { attack: .6, body: .6 });
  for (let i = 0; i < 10; i++)
    s.noise(random(.15, 1.8), random(2600, 6200), random(900, 1800), random(.02, .05), random(.12, .32), { q: .7, attack: .001, pan: random(-.6, .6) });
}, 300);

define('kindle', .22, s => {
  s.noise(0, 1700, 320, 1.5, .42, { pink: true, attack: .7, body: .5 });
  for (let i = 0; i < 5; i++)
    s.noise(random(.1, 1.2), random(2600, 5200), random(900, 1600), random(.02, .05), random(.08, .2), { q: .7, attack: .001, pan: random(-.6, .6) });
  s.bell(.95, 587.33, .9, .08, -.15);
  s.bell(1.15, 880, .9, .07, .2);
}, 300);

define('trueNameOk', .21, s => {
  s.chord(0, [293.66, 440, 587.33, 739.99], .86, .17, 'brass');
  s.bell(.066, 880, .95, .105, -.18);
  s.bell(.154, 1174.66, .82, .083, .18);
  s.noise(.2, 9500, 4200, .29, .11, { type: 'highpass', pan: -.38, toPan: .42 });
  [2349, 3520, 2960, 4699].forEach((hz, i) =>
    s.tone(.21 + i * .046, hz, .36, .034, { pan: i % 2 ? .42 : -.42 }));
});

define('trueNameFail', .14, s => {
  s.drum(0, 62, .26, .26);
  s.tone(0, 131, .24, .12, { wave: 'brass', to: 65, glide: .09 });
  s.noise(.012, 8400, 2300, .046, .26, { attack: .001 });
  s.tone(.012, 1810, .032, .075, { to: 640, glide: .02 });
});

define('encounter', .235, s => {
  s.noise(0, 2400, 9500, .46, .23, { attack: .227, q: .5, pan: -.3, toPan: .26 });
  s.tone(0, 55, .67, .161, { to: 73.42, glide: .24, attack: .16 });
  s.chord(.136, [73.42, 110, 155.56, 220], .7, .215, 'brass');
  s.noise(.231, 6100, 2700, .51, .185, { type: 'highpass', q: 0 });
  s.drum(.232, 58, .43, .231);
});

// Phase and initiative motifs share a D/A tonal center.
define('round', .195, s => {
  s.drum(0, 58, .61, .31);
  s.drum(.165, 48, .73, .249);
  s.noise(.012, 7100, 3600, .47, .142, { q: 1.8 });
  s.tone(.024, 1083, .63, .044);
  s.tone(.03, 1631, .51, .023, { pan: .22 });
}, 110);

define('battleStart', .28, s => {
  s.drum(0, 51, .81, .305);
  s.chord(.023, [73.42, 110, 146.83, 220, 293.66], .99, .218, 'brass');
  s.steel(.04, 962, .69, .085);
  s.noise(.052, 8400, 3200, .71, .18, { q: .55 });
  s.tone(.214, 440, .84, .108, { wave: 'brass', attack: .04, body: .44 });
}, 300);

define('diceTick', .022, s => {
  const f = random(1370, 1720);
  s.noise(0, 5200, 2500, .027, .255, { q: .72, attack: .001 });
  s.tone(0, f, .052, .084, { wave: 'triangle', attack: .001 });
  s.tone(.005, f * .48, .044, .062, { pan: random(-.23, .23) });
}, 35);

define('diceLock', .136, s => {
  snap(s, 0, .32);
  s.bell(.018, 880, .367, .095, -.17);
  s.bell(.088, 1318.51, .495, .087, .17);
});

define('turnMine', .164, s => {
  s.bell(0, 587.33, .42, .112, -.19);
  s.bell(.126, 880, .574, .116, .19);
  s.tone(.13, 440, .54, .058, { wave: 'organ', attack: .023 });
});

define('turnOther', .073, s => {
  s.tone(0, 174, .263, .103, { to: 146.83, glide: .047, attack: .01, wave: 'string' });
  s.tone(.014, 220, .213, .041);
  s.noise(0, 870, 250, .122, .16, { pink: true });
});

// Blades, elements and damage. Keep the leading edge short enough that a
// following hit/parry can read over the trailing air of the attack.
function slice(s: Cue, at: number, pan: number, speed: number, level: number) {
  s.noise(at, 1850, 9500, speed, level, {
    type: 'highpass', q: 0, attack: speed * .24, body: .3, pan, toPan: -pan
  });
  s.noise(at, 7700, 970, speed * 1.17, level * 1.37, {
    q: 2.3, attack: speed * .17, pan, toPan: -pan
  });
  s.tone(at + .009, 1580, speed * .83, level * .24, { to: 470, attack: .014, pan, toPan: -pan });
}

define('attack', .142, (s, opt) => {
  switch (opt.color) {
    case 'r':
      s.noise(0, 4800, 210, .255, .63, { q: .48, attack: .043, body: .32, pan: -.48, toPan: .4 });
      s.noise(.017, 930, 93, .37, .67, { pink: true, attack: .06, body: .43 });
      s.drum(.064, 51, .39, .323);
      [.065, .098, .137, .199].forEach(t => s.noise(t, random(3400, 6800), 780, .041, .173));
      break;
    case 'g':
      slice(s, 0, -.65, .116, .21);
      slice(s, .086, .62, .134, .235);
      break;
    case 'b':
      s.tone(0, 380, .153, .14, { to: 2140, glide: .088, wave: 'triangle', attack: .021, pan: -.41, toPan: .25 });
      s.noise(0, 760, 7900, .191, .39, { q: 1.7, attack: .06 });
      s.bell(.076, 1174.66, .44, .1, .22);
      s.tone(.083, 1760, .372, .05, { pan: -.22 });
      break;
    case 'black':
      s.tone(0, 96, .522, .184, {
        to: 34, glide: .276, attack: .086, body: .4, drive: true, wave: 'reed', filter: ['lowpass', 1300, 135, 1]
      });
      s.tone(.022, 65, .44, .168, { to: 41, attack: .088 });
      s.noise(0, 165, 2650, .22, .51, { pink: true, attack: .119, q: .53, pan: -.48, toPan: .48 });
      s.noise(.125, 4650, 97, .327, .485, { q: .47, pan: .36, toPan: -.38 });
      break;
    case 'white':
      s.noise(0, 1200, 8600, .31, .208, { attack: .065, body: .4 });
      s.tone(0, 426, .49, .109, { to: 880, glide: .077, attack: .06 });
      s.bell(.051, 1318.51, .56, .076, .25);
      s.glitter(.068, [1760, 2637.02, 3520], .031, .045);
      break;
    case 'yellow':
      [0, .029, .046, .114, .152].forEach((at, i) => {
        const pan = i % 2 ? -.38 : .38;
        s.noise(at, 9100, 850, .035, .435 - i * .052, { attack: .001, pan, q: .48 });
        s.tone(at, 1760 + 260 * i, .025, .087, { to: 233, wave: 'sawtooth', pan });
      });
      s.noise(.018, 1430, 9100, .292, .34, { q: 2.9, attack: .063, body: .4 });
      s.tone(.048, 2217.46, .302, .043, { wave: 'triangle' });
      break;
    case 'rainbow':
      s.noise(0, 410, 8600, .438, .33, { attack: .112, body: .53, pan: -.6, toPan: .58 });
      s.glitter(0, [293.66, 440, 587.33, 739.99, 880, 1108.73, 1318.51, 1760], .039, .117, .5);
      s.bell(.278, 2349.32, .537, .051, .22);
      break;
    default: // none, undeclared or mixed color
      s.noise(0, 4700, 380, .218, .401, { attack: .046, q: .56, body: .29, pan: -.55, toPan: .48 });
      s.noise(.021, 1170, 185, .214, .38, { pink: true, attack: .044, pan: -.27, toPan: .26 });
      s.tone(.019, random(685, 780), .163, .077, { to: 142, attack: .036, wave: 'triangle' });
  }
});

define('respond', .185, s => {
  s.noise(0, 570, 5400, .107, .327, { attack: .032, body: .47, pan: .35, toPan: -.26 });
  s.tone(0, 185, .119, .079, { to: 770, wave: 'triangle', attack: .022 });
  s.steel(.063, 643, .35, .097);
});

define('miss', .295, s => {
  const f = random(1010, 1085);
  s.steel(0, f, .81, .146);
  s.tone(.004, f * 1.007, .653, .069, { pan: -.33 });
  s.tone(0, 336, .142, .123, { to: 188, glide: .047, wave: 'triangle' });
  s.noise(.019, 10300, 4500, .159, .201, { pan: .53, toPan: -.46 });
  s.noise(.066, 7800, 2350, .079, .128, { pan: -.43 });
}, 65);

define('hit', .105, (s, opt) => {
  const dmg = opt.dmg == null ? 3 : Math.max(0, Number(opt.dmg) || 0);
  const power = Math.sqrt(Math.min(dmg / 15, 1));
  const level = .137 + power * .244;
  const duration = .143 + power * .313;
  const base = 101 - power * 51;
  const type = opt.dmgType;
  if ((opt.absorbed ?? 0) > 0) {
    s.tone(0, 1280, .21, .092, { to: 960, glide: .022, wave: 'triangle' });
    s.tone(.006, 1443, .174, .059, { pan: -.2 });
    s.noise(0, 5700, 1700, .071, .223);
    if (!dmg) {
      s.tone(0, 248, .097, .097, { to: 119 });
      return;
    }
  }
  if (type === 'loss') {
    s.tone(0, base * 2.7, duration * 1.65, level * .67, { to: 46, attack: .033, wave: 'reed', body: .39 });
    s.tone(.007, base * 2.86, duration * 1.44, level * .42, { to: 52, attack: .043, pan: -.25 });
    s.noise(0, 1870, 127, duration * 1.55, .431, { pink: true, attack: .05, q: 1.27 });
    return;
  }
  if (type === 'blunt') {
    s.tone(0, base * 2.18, duration * 1.19, level * .88, { to: base * .81, glide: .047, body: .32 });
    s.noise(0, 620, 81, duration, level * 1.81, { q: .53, pink: true });
    s.tone(.01, base * 1.42, duration * .82, level * .46, { to: base, wave: 'triangle' });
    return;
  }
  s.drum(0, base, duration, level);
  s.noise(0, 3700 - 1300 * power, 310, .073 + power * .041, level * 1.25, { q: .46, attack: .001 });
  if (type === 'fixed') {
    s.steel(.003, 766, .221, .091);
  } else if (type === 'true' || type === true || type === 'pierce') {
    const f = type === 'pierce' ? 1850 : 1396.91;
    s.tone(0, f * 1.75, .285, .078, { to: f, glide: .018, pan: .21 });
    s.tone(.009, f * 1.53, .313, .046, { pan: -.19 });
    s.noise(.004, 9100, 2910, .122, .242, { q: 1.41 });
  }
}, 60);

define('heal', .217, s => {
  s.glitter(0, [392, 493.88, 587.33, 783.99], .059, .118, .598);
  s.bell(.236, 987.77, .705, .068, .23);
  s.tone(.045, 196, .8, .082, { wave: 'organ', attack: .112, body: .32 });
  s.noise(.112, 2900, 7500, .381, .078, { attack: .127 });
});

define('ability', .237, (s, opt) => {
  if (opt.hr) {
    s.noise(0, 330, 7400, .546, .44, { attack: .287, q: .51, pan: -.49, toPan: .48 });
    s.tone(0, 96, .431, .167, { to: 389, attack: .173, body: .53, wave: 'string' });
    s.drum(.263, 42, .931, .343);
    s.chord(.256, [110, 164.81, 220, 329.63, 440], 1.138, .201, 'brass', .026);
    s.glitter(.315, [659.25, 880, 1318.51, 1760, 1975.53, 2637.02, 3520], .077, .096, .7);
    s.noise(.278, 9500, 2500, .84, .146, { q: .54 });
  } else {
    s.tone(0, 220, .322, .11, { wave: 'triangle', to: 659.25, glide: .137, attack: .06, body: .4 });
    s.noise(0, 480, 5840, .248, .31, { attack: .108, q: 1.18 });
    s.bell(.123, 987.77, .54, .098);
    s.tone(.13, 493.88, .412, .055, { pan: -.3 });
  }
});

define('death', .32, s => {
  s.drum(.01, 39, 1.116, .317);
  s.noise(0, 1100, 53, .923, .343, { pink: true, attack: .057 });
  s.bell(0, 220, 1.082, .142, -.21);
  s.bell(.296, 146.83, 1.438, .159, .21);
  s.tone(.297, 205.2, 1.212, .067);
  s.tone(.314, 111, 1.266, .119, { to: 55, attack: .088, wave: 'organ' });
}, 190);

define('battleEnd', .254, s => {
  s.chord(0, [146.83, 220, 293.66, 349.23], .641, .149, 'string');
  s.chord(.39, [73.42, 146.83, 220, 293.66, 440], 1.293, .163);
  s.drum(.394, 55, .938, .214);
  s.bell(.464, 587.33, .962, .081, .18);
}, 360);

// Seals, revelations, Akasha and the draft.
define('sealUse', .274, s => {
  s.tone(0, 164.81, .393, .148, { to: 987.77, glide: .283, attack: .161, body: .55, wave: 'string' });
  s.noise(0, 420, 6900, .401, .373, { q: .66, attack: .23 });
  s.noise(.259, 7900, 231, .611, .44, { pink: true, q: .59, body: .48 });
  s.tone(.26, 174, .438, .222, { to: 55, glide: .119 });
  s.glitter(.263, [2217, 3325, 1760, 2794, 4186, 2349], .038, .076, .439);
  [.264, .289, .37, .424, .533, .639].forEach((at, i) => {
    s.noise(at, random(4700, 9100), 1650, .048, .255 - .033 * i, { pan: random(-.6, .6) });
  });
});

define('sealGain', .229, s => {
  s.noise(0, 230, 4400, .32, .312, { pink: true, attack: .129, q: .71 });
  s.chord(.018, [220, 329.63, 440], .739, .117, 'organ', .061);
  s.bell(.043, 659.25, .569, .089, -.24);
  s.bell(.166, 880, .727, .097, .24);
  s.glitter(.244, [1318.51, 1760, 2637.02], .064, .047);
});

define('trueNameOk', .252, s => {
  s.chord(0, [146.83, 220, 293.66], .41, .175, 'brass');
  s.chord(.203, [196, 293.66, 392, 493.88, 587.33], .944, .191, 'brass');
  s.bell(.226, 783.99, .884, .086);
  s.glitter(.247, [987.77, 1174.66, 1567.98], .063, .068, .591);
  s.noise(.195, 7300, 3400, .44, .12, { q: .56 });
}, 210);

define('trueNameFail', .09, s => {
  s.tone(0, 246.94, .332, .145, { wave: 'reed', to: 164.81, attack: .009, body: .29 });
  s.tone(.008, 261.63, .286, .121, { wave: 'triangle', to: 174.61, attack: .008 });
  s.noise(0, 1800, 160, .234, .303, { pink: true, q: .62 });
  s.tone(.046, 112, .267, .116, { to: 70 });
}, 135);

define('spiritStep', .3, s => {
  s.noise(0, 700, 5200, .62, .13, { attack: .3, q: .8, pan: -.3, toPan: .26 });
  s.tone(0, 293.66, .66, .085, { to: 587.33, glide: .5, attack: .2 });
  s.bell(.46, 1174.66, .7, .07, .2);
}, 160);

define('spiritDone', .34, s => {
  s.noise(0, 8200, 900, .34, .2, { type: 'highpass' });
  s.tone(.02, 220, .8, .11, { to: 880, glide: .6, attack: .16 });
  s.chord(.62, [220, 329.63, 440, 659.25], 1.2, .17, 'organ', .03);
  s.glitter(.64, [1318.51, 1760, 2217.46, 2637.02], .07, .066, .7);
}, 320);

define('akashaLand', .352, s => {
  s.tone(0, 2349.32, .803, .105, { to: 146.83, glide: .472, attack: .131, body: .52, pan: -.34, toPan: .25 });
  s.noise(.008, 9800, 185, .913, .375, { q: .58, attack: .285, body: .47 });
  s.drum(.437, 43, 1.163, .31);
  s.chord(.354, [73.42, 146.83, 220, 293.66, 440, 659.25], 1.73, .165, 'organ', .039);
  s.glitter(.479, [1174.66, 1760, 2349.32, 2637.02, 3520, 2349.32, 1760], .123, .068, .891);
}, 420);

define('akashaPlace', .203, s => {
  s.tone(0, 187, .244, .152, { to: 85, glide: .053, wave: 'triangle' });
  s.noise(0, 1570, 269, .131, .191, { pink: true });
  s.bell(.033, 739.99, .619, .087, .12);
  s.tone(.068, 1108.73, .464, .048, { pan: -.25, attack: .022 });
});

define('akashaWin', .327, s => {
  s.chord(0, [110, 164.81, 220, 329.63], .493, .165, 'brass');
  s.bell(.152, 440, .37, .086, -.26);
  s.bell(.303, 659.25, .391, .08, .26);
  s.drum(.501, 48, 1.19, .287);
  s.chord(.501, [73.42, 146.83, 220, 369.99, 440], 1.924, .162);
  s.chord(.526, [146.83, 220, 293.66, 440, 587.33], 1.328, .166, 'brass', .025);
  s.bell(.728, 1174.66, 1.354, .087, -.18);
  s.glitter(.87, [1479.98, 1760, 2349.32, 3520], .102, .062, .79);
}, 650);

define('killReward', .131, s => {
  s.noise(0, 7400, 3000, .043, .198);
  s.bell(0, 1174.66, .237, .087, -.24);
  s.bell(.069, 1479.98, .273, .087);
  s.bell(.138, 1760, .44, .087, .24);
  s.tone(.146, 4173, .188, .024);
});

define('prize', .218, s => {
  s.noise(0, 2200, 9600, .388, .173, { attack: .172, q: .6 });
  s.chord(.085, [261.63, 392, 523.25, 659.25], .86, .105, 'string', .045);
  s.glitter(.034, [783.99, 1046.5, 1318.51, 1567.98, 2093, 2637.02], .058, .078, .583);
  s.bell(.359, 1046.5, .78, .077);
});

define('draftPick', .071, s => {
  snap(s, 0, .356, 1.14);
  s.tone(.009, 292, .162, .16, { to: 109, glide: .048 });
  s.tone(.025, 659.25, .219, .078, { wave: 'string' });
  s.tone(.028, 987.77, .171, .046, { pan: .14 });
});

define('draftNewPack', .118, s => {
  [0, .157].forEach((at, i) => {
    const side = i ? 1 : -1;
    s.noise(at, 810, 5300, .16, .242, { attack: .044, body: .41, pan: .4 * side, toPan: -.4 * side });
    for (let k = 0; k < 5; k++) {
      s.noise(at + .024 * k, 4200 + 510 * k, 1220, .046, .209, { pan: (.48 - .24 * k) * side, q: .65 });
    }
    s.bell(at + .096, i ? 659.25 : 523.25, i ? .55 : .341, .089, side * .17);
  });
}, 175);

define('chainPush', .15, s => {
  snap(s, 0, .25);
  s.bell(.025, 659, .31, .12);
});
define('chainOpen', .2, s => s.glitter(0, [784, 988, 1175], .038, .09, .22));
define('chainPass', .04, s => s.tone(0, 523, .105, .08, { wave: 'reed', to: 392 }));
define('chainResolve', .26, s => {
  s.chord(0, [330, 494, 659], .39, .1, 'organ');
  s.bell(.045, 988, .37, .095);
});
define('chainNegate', .18, s => {
  s.steel(0, 739, .22, .13);
  s.tone(.035, 247, .26, .14, { wave: 'reed', to: 82 });
});
define('ultimate', .33, s => {
  s.noise(0, 240, 5400, .32, .31, { pink: true, attack: .24 });
  s.glitter(.06, [392, 523, 784, 1046, 1568], .05, .12);
  s.drum(.31, 54, .68, .38);
  s.chord(.31, [131, 196, 262, 330, 392], .85, .16, 'brass');
}, 400);

const aliases = new Map(Object.entries({
  click: 'uiClick', play: 'cardPlay', guard: 'respond', key: 'sealUse', win: 'akashaWin'
}));

function play(name: string, opts?: CueOptions) {
  name = aliases.get(name) ?? name;
  if (!enabled || volume === 0 || !mix) return;
  const score = scores.get(name);
  if (!score || (mix.ctx.state && mix.ctx.state !== 'running')) return;
  const now = mix.ctx.currentTime;
  const last = mix.last.get(name);
  if (last != null && (now - last) * 1000 < score.cooldown - 1e-6) return;
  // onended callbacks can be delayed when a busy main thread catches up.
  for (const voice of mix.voices) {
    if (voice.end <= now) mix.voices.delete(voice);
  }
  mix.last.set(name, now);
  try {
    score.render(new Cue(mix, now, score.wet), opts || {});
  } catch (_) { /* A failed sound must never interrupt a game action. */ }
}

export const audioManager = {
  unlock,
  isEnabled: () => enabled,
  setEnabled,
  getVolume: () => volume,
  setVolume,
  play,
  list: () => [...scores.keys(), ...aliases.keys()]
};


if (typeof document !== 'undefined') {
  const once = { once: true, capture: true, passive: true };
  document.addEventListener('pointerdown', unlock, once);
  document.addEventListener('keydown', unlock, once);
}
// UI settings may also be changed directly through Zustand.
usePresentationStore.subscribe((state, previous) => {
  if (state.sfxEnabled !== previous.sfxEnabled && state.sfxEnabled !== enabled) setEnabled(state.sfxEnabled);
  if (state.sfxVolume !== previous.sfxVolume && state.sfxVolume !== volume) setVolume(state.sfxVolume);
});
