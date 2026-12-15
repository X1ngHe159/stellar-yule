/*
 * 星穹之树 · 声音
 * 纯 WebAudio 合成的星夜氛围：D 大调长音垫底、轻风与延迟回声。
 * 只有用户主动开启后才会创建 AudioContext，并只在用户手势内恢复播放。
 */
(function () {
  'use strict';

  function CosmicAudio() {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    this.supported = !!Ctx;
    this.ctx = null;
    this.enabled = false;
    this.master = null;
    this.bus = null;
    this.delayA = null;
    this.delayB = null;
    this._suspendTimer = 0;
    this._built = false;
  }

  CosmicAudio.prototype._pan = function (node, pan) {
    var ctx = this.ctx;
    if (typeof ctx.createStereoPanner === 'function') {
      var panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      node.connect(panner);
      panner.connect(this.bus);
      return panner;
    }
    node.connect(this.bus);
    return node;
  };

  CosmicAudio.prototype._voice = function (spec, dest) {
    var ctx = this.ctx;
    var osc = ctx.createOscillator();
    osc.type = spec.type;
    osc.frequency.value = spec.freq;
    if (spec.detune) osc.detune.value = spec.detune;

    var amp = ctx.createGain();
    amp.gain.value = spec.gain;

    // 缓慢起伏，让长音像呼吸
    var lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = spec.lfo || 0.05;
    var lfoGain = ctx.createGain();
    lfoGain.gain.value = spec.gain * (spec.depth || 0.35);
    lfo.connect(lfoGain);
    lfoGain.connect(amp.gain);

    osc.connect(amp);
    if (dest) amp.connect(dest);
    else this._pan(amp, spec.pan || 0);

    osc.start();
    lfo.start();
  };

  CosmicAudio.prototype._build = function () {
    var ctx = this.ctx;
    this._built = true;

    // 主输出：增益 → 压缩 → 扬声器
    var master = this.master = ctx.createGain();
    master.gain.value = 0;
    if (typeof ctx.createDynamicsCompressor === 'function') {
      var comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 20;
      comp.ratio.value = 3;
      comp.attack.value = 0.012;
      comp.release.value = 0.45;
      master.connect(comp);
      comp.connect(ctx.destination);
    } else {
      master.connect(ctx.destination);
    }

    var bus = this.bus = ctx.createGain();
    bus.gain.value = 1;
    bus.connect(master);

    /* ---------- 回声延迟 ---------- */
    function makeDelay(time, wet, feedback) {
      var delay = ctx.createDelay(1.5);
      delay.delayTime.value = time;
      var fb = ctx.createGain();
      fb.gain.value = feedback;
      var wetGain = ctx.createGain();
      wetGain.gain.value = wet;
      var tone = ctx.createBiquadFilter();
      tone.type = 'lowpass';
      tone.frequency.value = 1700;
      tone.Q.value = 0.4;

      bus.connect(tone);
      tone.connect(delay);
      delay.connect(fb);
      fb.connect(tone);
      delay.connect(wetGain);
      wetGain.connect(master);
      return delay;
    }
    this.delayA = makeDelay(0.46, 0.25, 0.30);
    this.delayB = makeDelay(0.71, 0.17, 0.26);

    /* ---------- 低频长音：D2 A2 D3 F#3 A3 D4 ---------- */
    var droneFilter = ctx.createBiquadFilter();
    droneFilter.type = 'lowpass';
    droneFilter.frequency.value = 410;
    droneFilter.Q.value = 0.65;
    droneFilter.connect(bus);

    // 截止频率缓慢摆动
    var cutoffLfo = ctx.createOscillator();
    cutoffLfo.type = 'sine';
    cutoffLfo.frequency.value = 0.031;
    var cutoffDepth = ctx.createGain();
    cutoffDepth.gain.value = 150;
    cutoffLfo.connect(cutoffDepth);
    cutoffDepth.connect(droneFilter.frequency);
    cutoffLfo.start();

    var droneVoices = [
      { freq: 73.42, type: 'sine', gain: 0.100, detune: -3, lfo: 0.052, depth: 0.30, pan: 0.0 },
      { freq: 110.00, type: 'triangle', gain: 0.052, detune: 4, lfo: 0.071, depth: 0.38, pan: -0.22 },
      { freq: 146.83, type: 'sine', gain: 0.058, detune: 0, lfo: 0.043, depth: 0.34, pan: 0.18 },
      { freq: 185.00, type: 'triangle', gain: 0.030, detune: 5, lfo: 0.088, depth: 0.48, pan: -0.14 },
      { freq: 220.00, type: 'sine', gain: 0.032, detune: -4, lfo: 0.061, depth: 0.44, pan: 0.30 },
      { freq: 293.66, type: 'sine', gain: 0.012, detune: 2, lfo: 0.095, depth: 0.55, pan: -0.30 }
    ];
    for (var i = 0; i < droneVoices.length; i++) {
      this._voice(droneVoices[i], droneFilter);
    }

    /* ---------- 高处微光 ---------- */
    var airVoices = [
      { freq: 369.99, type: 'sine', gain: 0.0075, detune: 3, lfo: 0.085, depth: 0.7, pan: -0.38 },
      { freq: 440.00, type: 'sine', gain: 0.0055, detune: -3, lfo: 0.067, depth: 0.7, pan: 0.36 },
      { freq: 587.33, type: 'sine', gain: 0.0032, detune: 0, lfo: 0.051, depth: 0.8, pan: 0.12 }
    ];
    for (var a = 0; a < airVoices.length; a++) {
      this._voice(airVoices[a], null);
    }

    /* ---------- 星风：粉噪经过带通 ---------- */
    try {
      var len = Math.floor(ctx.sampleRate * 2);
      var buffer = ctx.createBuffer(2, len, ctx.sampleRate);
      for (var ch = 0; ch < 2; ch++) {
        var data = buffer.getChannelData(ch);
        var b0 = 0;
        for (var n = 0; n < len; n++) {
          var white = Math.random() * 2 - 1;
          b0 = 0.980 * b0 + 0.020 * white;
          data[n] = b0 * 4.2;
        }
      }
      var noise = ctx.createBufferSource();
      noise.buffer = buffer;
      noise.loop = true;
      var band = ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.value = 480;
      band.Q.value = 0.65;
      var nGain = ctx.createGain();
      nGain.gain.value = 0.020;
      var nLfo = ctx.createOscillator();
      nLfo.type = 'sine';
      nLfo.frequency.value = 0.027;
      var nLfoGain = ctx.createGain();
      nLfoGain.gain.value = 0.008;
      noise.connect(band);
      band.connect(nGain);
      nGain.connect(bus);
      nLfo.connect(nLfoGain);
      nLfoGain.connect(nGain.gain);
      noise.start();
      nLfo.start();
    } catch (e) { /* 噪声缓冲失败不影响长音 */ }
  };

  CosmicAudio.prototype._init = function () {
    if (this._built) return;
    var Ctx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new Ctx();
    this._build();
  };

  CosmicAudio.prototype.toggle = function () {
    if (!this.supported) return Promise.resolve(false);
    if (!this.ctx) this._init();
    var ctx = this.ctx;
    this.enabled = !this.enabled;

    if (this.enabled) {
      if (this._suspendTimer) {
        clearTimeout(this._suspendTimer);
        this._suspendTimer = 0;
      }
      var self = this;
      var fadeIn = function () {
        if (!self.enabled) return;
        var now = ctx.currentTime;
        var g = self.master.gain;
        g.cancelScheduledValues(now);
        g.setTargetAtTime(0.60, now, 0.45);
      };
      if (ctx.state !== 'running') {
        var p = null;
        try { p = ctx.resume(); } catch (e) { p = null; }
        if (p && typeof p.then === 'function') {
          return p.then(function () {
            fadeIn();
            return true;
          }, function () {
            self.enabled = false;
            return false;
          });
        }
      }
      fadeIn();
      return Promise.resolve(true);
    }

    var nowOff = ctx.currentTime;
    var gain = this.master.gain;
    gain.cancelScheduledValues(nowOff);
    gain.setTargetAtTime(0.0, nowOff, 0.16);
    var selfOff = this;
    this._suspendTimer = setTimeout(function () {
      selfOff._suspendTimer = 0;
      if (!selfOff.enabled && selfOff.ctx && selfOff.ctx.state === 'running') {
        try { selfOff.ctx.suspend(); } catch (e) { /* ignore */ }
      }
    }, 1100);
    return Promise.resolve(false);
  };

  CosmicAudio.prototype._chime = function (freq, when, gain, decay, pan) {
    var ctx = this.ctx;
    var out = ctx.createGain();
    out.gain.value = 1;
    this._pan(out, pan || 0);

    var osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    var env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, when);
    env.gain.exponentialRampToValueAtTime(gain, when + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, when + decay);
    osc.connect(env);
    env.connect(out);

    var osc2 = ctx.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.value = freq * 2.006;
    var env2 = ctx.createGain();
    env2.gain.setValueAtTime(0.0001, when);
    env2.gain.exponentialRampToValueAtTime(gain * 0.26, when + 0.006);
    env2.gain.exponentialRampToValueAtTime(0.0001, when + decay * 0.55);
    osc2.connect(env2);
    env2.connect(out);

    osc.start(when);
    osc2.start(when);
    osc.stop(when + decay + 0.08);
    osc2.stop(when + decay * 0.6 + 0.08);
  };

  CosmicAudio.prototype.wish = function () {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running') return;
    var ctx = this.ctx;
    var t = ctx.currentTime + 0.04;
    var scale = [587.33, 659.25, 739.99, 880.00, 987.77, 1174.66, 1318.51];

    // 低处的引子
    this._chime(293.66, t, 0.10, 1.8, 0.0);
    this._chime(440.00, t + 0.03, 0.07, 1.6, -0.18);
    t += 0.11;

    // 沿着 D 大调五声音阶上行
    var idx = Math.random() < 0.45 ? 0 : 1;
    var count = 0;
    while (count < 6 && idx < scale.length) {
      var g = 0.115 - count * 0.008;
      var pan = (Math.random() - 0.5) * 0.7;
      var decay = 1.5 + Math.random() * 0.8;
      this._chime(scale[idx], t, g, decay, pan);
      idx += Math.random() < 0.32 ? 2 : 1;
      t += 0.105 + Math.random() * 0.05;
      count++;
    }
    this._chime(scale[scale.length - 1], t + 0.06, 0.045, 2.6, 0.2);
  };

  Yule.CosmicAudio = CosmicAudio;
})();
