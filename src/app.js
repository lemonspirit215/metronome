(() => {
  'use strict';

  const STORAGE_KEYS = {
    songs: 'live_metronome_songs_v1',
    normalSettings: 'live_metronome_normal_settings_v1',
  };

  const TIME_SIGNATURES = ['2/4', '3/4', '4/4', '5/4', '6/8', '7/8'];
  const SOUND_TYPES = ['click', 'woodblock', 'cowbell'];
  const COUNTIN_SOUND_TYPES = ['stick', 'hihat', 'beep', 'same'];

  const DEFAULT_NORMAL_SETTINGS = {
    bpm: 120,
    timeSignature: '4/4',
    sound: 'woodblock',
    countInSound: 'stick',
    countIn: 4,
    accentEnabled: true,
  };

  const DEFAULT_SONGS = [
    {
      id: 'song-001',
      title: 'Fly Me To The Moon',
      countIn: 4,
      endMeasure: 64,
      events: [
        { measure: 1, section: 'Intro', bpm: 120, timeSignature: '4/4' },
        { measure: 17, section: 'A', bpm: 120, timeSignature: '4/4' },
        { measure: 33, section: 'Solo', bpm: 140, timeSignature: '4/4' },
        { measure: 49, section: 'Shout', bpm: 160, timeSignature: '4/4' },
      ],
    },
    {
      id: 'song-002',
      title: 'Sing Sing Sing',
      countIn: 4,
      endMeasure: 80,
      events: [
        { measure: 1, section: 'Drums Intro', bpm: 180, timeSignature: '4/4' },
        { measure: 9, section: 'Theme A', bpm: 184, timeSignature: '4/4' },
        { measure: 25, section: 'Clarinet Solo', bpm: 188, timeSignature: '4/4' },
        { measure: 49, section: 'Trumpet', bpm: 192, timeSignature: '4/4' },
        { measure: 65, section: 'Ending', bpm: 196, timeSignature: '4/4' },
      ],
    },
    {
      id: 'song-003',
      title: 'Autumn Leaves',
      countIn: 4,
      endMeasure: 48,
      events: [
        { measure: 1, section: 'Rubato -> In Tempo', bpm: 132, timeSignature: '4/4' },
        { measure: 33, section: 'Bridge', bpm: 136, timeSignature: '4/4' },
      ],
    },
  ];

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function parseTimeSignature(ts) {
    const match = String(ts || '4/4').match(/^(\d+)\s*\/\s*(\d+)$/);
    if (!match) return { beats: 4, unit: 4 };
    const beats = Math.max(1, Math.min(16, Number.parseInt(match[1], 10)));
    const unit = Number.parseInt(match[2], 10) || 4;
    return { beats, unit };
  }

  function clamp(num, min, max) {
    return Math.min(max, Math.max(min, num));
  }

  function generateId() {
    return 'song-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  }

  function normalizeSong(raw) {
    const rawEvents = Array.isArray(raw.events)
      ? raw.events
      : Array.isArray(raw.sections)
      ? raw.sections
      : [];

    const events = rawEvents
      .map((ev) => ({
        measure: Math.max(1, Number.parseInt(ev.measure, 10) || 1),
        section: typeof ev.section === 'string' ? ev.section.trim() : '',
        bpm: clamp(Number.parseInt(ev.bpm, 10) || 120, 20, 300),
        timeSignature: TIME_SIGNATURES.includes(ev.timeSignature) ? ev.timeSignature : '4/4',
      }))
      .sort((a, b) => a.measure - b.measure);

    if (events.length === 0) {
      events.push({ measure: 1, section: 'Intro', bpm: 120, timeSignature: '4/4' });
    }

    const maxEventMeasure = events[events.length - 1].measure;
    const rawEnd = Number.parseInt(raw.endMeasure, 10);
    const endMeasure = Number.isFinite(rawEnd) && rawEnd >= 1
      ? Math.max(rawEnd, maxEventMeasure)
      : Math.max(32, maxEventMeasure + 15);

    const rawCountIn = Number.parseInt(raw.countIn, 10);
    const countIn = Number.isFinite(rawCountIn) && rawCountIn >= 0 ? clamp(rawCountIn, 0, 32) : 4;

    return {
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : generateId(),
      title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : 'Untitled Song',
      countIn,
      endMeasure,
      events,
      createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : 0,
    };
  }

  function toExportSong(song) {
    return {
      id: song.id,
      title: song.title,
      countIn: song.countIn,
      endMeasure: song.endMeasure,
      events: song.events,
    };
  }

  function getActiveEventAtMeasure(song, measure) {
    if (!song || !Array.isArray(song.events) || song.events.length === 0) {
      return { measure: 1, section: '', bpm: 120, timeSignature: '4/4' };
    }
    let active = song.events[0];
    for (const ev of song.events) {
      if (ev.measure <= measure) {
        active = ev;
      } else {
        break;
      }
    }
    return active;
  }

  function getNextEventAfterMeasure(song, measure) {
    if (!song || !Array.isArray(song.events)) return null;
    for (const ev of song.events) {
      if (ev.measure > measure) {
        return ev;
      }
    }
    return null;
  }

  class MetronomeEngine {
    constructor() {
      this.audioCtx = null;
      this.masterGain = null;
      this.timerId = null;
      this.rafId = null;
      this.resumeTimerId = null;
      this.isRunning = false;
      this.runToken = 0;
      this.lookaheadMs = 25;
      this.scheduleAheadTime = 0.1;

      this.config = null;
      this.phase = 'play';
      this.measure = 1;
      this.beat = 1;
      this.countInBeat = 1;
      this.nextNoteTime = 0;
      this.startAudioTime = 0;
      this.startWallTime = 0;
      this.hasRecoveredStall = false;
      this.hasReachedEnd = false;
      this.completionTime = 0;
      this.uiQueue = [];
      this.noiseBuffer = null;
    }

    nowMs() {
      return typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
    }

    ensureNoiseBuffer(ctx) {
      if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
        return this.noiseBuffer;
      }
      const length = Math.floor(ctx.sampleRate * 0.08);
      const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i += 1) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buffer;
      return buffer;
    }

    resetAudioContext() {
      if (this.masterGain) {
        try {
          this.masterGain.disconnect();
        } catch (_) {
          // Ignore disconnect errors
        }
        this.masterGain = null;
      }
      if (this.audioCtx) {
        const oldCtx = this.audioCtx;
        this.audioCtx = null;
        this.noiseBuffer = null;
        if (typeof oldCtx.close === 'function' && oldCtx.state !== 'closed') {
          oldCtx.close().catch(() => {});
        }
      }
    }

    getDestination() {
      if (this.masterGain) return this.masterGain;
      return this.audioCtx ? this.audioCtx.destination : null;
    }

    prepareAudioContext() {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (this.audioCtx && (this.audioCtx.state === 'closed' || this.audioCtx.state === 'interrupted')) {
        this.resetAudioContext();
      }
      if (!this.audioCtx) {
        this.audioCtx = new AudioCtx();
      }
      if (!this.masterGain && this.audioCtx) {
        this.masterGain = this.audioCtx.createGain();
        this.masterGain.connect(this.audioCtx.destination);
      }
      if (this.audioCtx.state !== 'running' && typeof this.audioCtx.resume === 'function') {
        try {
          const res = this.audioCtx.resume();
          return res && typeof res.then === 'function' ? res.catch(() => {}) : Promise.resolve();
        } catch (_) {
          return Promise.resolve();
        }
      }
      return Promise.resolve();
    }

    startClockLoop(token) {
      if (!this.isRunning || this.runToken !== token || !this.audioCtx) return;

      if (!this.masterGain) {
        this.masterGain = this.audioCtx.createGain();
        this.masterGain.connect(this.audioCtx.destination);
      }
      this.masterGain.gain.setValueAtTime(1, this.audioCtx.currentTime);
      this.startAudioTime = this.audioCtx.currentTime;
      this.startWallTime = this.nowMs();
      this.hasRecoveredStall = false;
      this.nextNoteTime = this.audioCtx.currentTime + 0.04;

      if (this.timerId !== null) {
        window.clearInterval(this.timerId);
      }
      this.timerId = window.setInterval(() => this.scheduler(), this.lookaheadMs);
      this.scheduler();
      this.scheduleUiLoop();
    }

    start(config) {
      this.stop(true);
      const token = this.runToken;

      this.config = config;
      this.isRunning = true;
      this.hasReachedEnd = false;
      this.completionTime = 0;
      this.uiQueue = [];

      const countInTotal = Math.max(0, Number.parseInt(config.countInBeats, 10) || 0);
      this.measure = Math.max(1, Number.parseInt(config.startMeasure, 10) || 1);
      this.beat = 1;
      this.countInBeat = 1;
      this.phase = countInTotal > 0 ? 'countin' : 'play';

      const resumePromise = this.prepareAudioContext();
      wakeLock.request();

      if (this.audioCtx && this.audioCtx.state === 'running') {
        this.startClockLoop(token);
        return;
      }

      let started = false;
      const begin = () => {
        if (started) return;
        started = true;
        if (this.resumeTimerId !== null) {
          window.clearTimeout(this.resumeTimerId);
          this.resumeTimerId = null;
        }
        if (!this.isRunning || this.runToken !== token) return;
        if (this.audioCtx && this.audioCtx.state !== 'running') {
          this.resetAudioContext();
          this.prepareAudioContext();
        }
        this.startClockLoop(token);
      };

      resumePromise.then(begin, begin);
      this.resumeTimerId = window.setTimeout(begin, 600);
    }

    stop(silent = false) {
      this.runToken += 1;
      if (this.resumeTimerId !== null) {
        window.clearTimeout(this.resumeTimerId);
        this.resumeTimerId = null;
      }
      if (this.timerId !== null) {
        window.clearInterval(this.timerId);
        this.timerId = null;
      }
      if (this.rafId !== null) {
        window.cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (this.masterGain) {
        try {
          this.masterGain.disconnect();
        } catch (_) {
          // Ignore disconnect errors
        }
        this.masterGain = null;
      }
      const wasRunning = this.isRunning;
      this.isRunning = false;
      this.uiQueue = [];
      this.hasReachedEnd = false;
      wakeLock.release();
      if (!silent && wasRunning && this.config && typeof this.config.onStop === 'function') {
        this.config.onStop();
      }
    }

    scheduler() {
      if (!this.isRunning || !this.audioCtx || !this.config) return;

      const elapsedWall = this.nowMs() - this.startWallTime;
      if (
        !this.hasRecoveredStall &&
        elapsedWall > 600 &&
        this.audioCtx.currentTime <= this.startAudioTime + 0.001
      ) {
        this.hasRecoveredStall = true;
        const savedConfig = this.config;
        this.resetAudioContext();
        this.start(savedConfig);
        return;
      }

      if (this.audioCtx.state !== 'running') {
        if (typeof this.audioCtx.resume === 'function') {
          this.audioCtx.resume().catch(() => {});
        }
        return;
      }

      if (this.nextNoteTime < this.audioCtx.currentTime - 1.0) {
        this.nextNoteTime = this.audioCtx.currentTime + 0.02;
      }

      while (
        !this.hasReachedEnd &&
        this.nextNoteTime < this.audioCtx.currentTime + this.scheduleAheadTime
      ) {
        this.scheduleCurrentStep();
      }
    }

    scheduleCurrentStep() {
      const cfg = this.config;
      const sound = typeof cfg.getSound === 'function' ? cfg.getSound() : 'woodblock';
      const accentEnabled = typeof cfg.isAccentEnabled === 'function' ? cfg.isAccentEnabled() : true;

      if (this.phase === 'countin') {
        const countInTotal = Math.max(0, Number.parseInt(cfg.countInBeats, 10) || 0);
        const startInfo = cfg.getMeasureInfo(this.measure);
        const { beats: beatsPerMeasure } = parseTimeSignature(startInfo.timeSignature);
        const isAccent = accentEnabled && (this.countInBeat - 1) % beatsPerMeasure === 0;
        const countInSetting =
          typeof cfg.getCountInSound === 'function' ? cfg.getCountInSound() : 'stick';
        const effectiveSound = countInSetting === 'same' ? sound : countInSetting;

        this.playSound(this.nextNoteTime, effectiveSound, isAccent);
        this.uiQueue.push({
          time: this.nextNoteTime,
          phase: 'countin',
          measure: this.measure,
          beat: this.countInBeat,
          beatsPerMeasure: countInTotal,
          bpm: startInfo.bpm,
          timeSignature: startInfo.timeSignature,
          section: startInfo.section || '',
          countInBeat: this.countInBeat,
          countInTotal,
        });

        this.nextNoteTime += 60 / startInfo.bpm;
        this.countInBeat += 1;

        if (this.countInBeat > countInTotal) {
          this.phase = 'play';
          this.beat = 1;
        }
        return;
      }

      const info = cfg.getMeasureInfo(this.measure);
      const { beats: beatsPerMeasure } = parseTimeSignature(info.timeSignature);
      const isAccent = accentEnabled && this.beat === 1;

      this.playSound(this.nextNoteTime, sound, isAccent);
      this.uiQueue.push({
        time: this.nextNoteTime,
        phase: 'play',
        measure: this.measure,
        beat: this.beat,
        beatsPerMeasure,
        bpm: info.bpm,
        timeSignature: info.timeSignature,
        section: info.section || '',
      });

      this.nextNoteTime += 60 / info.bpm;
      this.beat += 1;

      if (this.beat > beatsPerMeasure) {
        const endMeasure = cfg.endMeasure ? Number.parseInt(cfg.endMeasure, 10) : null;
        if (endMeasure && this.measure >= endMeasure) {
          this.hasReachedEnd = true;
          this.completionTime = this.nextNoteTime;
          return;
        }
        this.beat = 1;
        this.measure += 1;
      }
    }

    scheduleUiLoop() {
      if (this.rafId !== null) {
        window.cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }

      const tick = () => {
        if (!this.isRunning || !this.audioCtx) return;

        let didComplete = false;
        try {
          const now = this.audioCtx.currentTime;
          while (this.uiQueue.length > 0 && this.uiQueue[0].time <= now + 0.015) {
            const event = this.uiQueue.shift();
            if (this.config && typeof this.config.onBeat === 'function') {
              this.config.onBeat(event);
            }
          }

          if (this.hasReachedEnd && this.uiQueue.length === 0 && now >= this.completionTime) {
            const onComplete = this.config && this.config.onComplete;
            didComplete = true;
            this.stop(true);
            if (typeof onComplete === 'function') {
              onComplete();
            }
            return;
          }
        } finally {
          if (!didComplete && this.isRunning && this.audioCtx) {
            this.rafId = window.requestAnimationFrame(tick);
          }
        }
      };

      this.rafId = window.requestAnimationFrame(tick);
    }

    playSound(time, soundType, isAccent) {
      const ctx = this.audioCtx;
      if (!ctx) return;

      if (soundType === 'click') {
        this.playClick(ctx, time, isAccent);
      } else if (soundType === 'cowbell') {
        this.playCowbell(ctx, time, isAccent);
      } else if (soundType === 'stick') {
        this.playStick(ctx, time, isAccent);
      } else if (soundType === 'hihat') {
        this.playHihat(ctx, time, isAccent);
      } else if (soundType === 'beep') {
        this.playBeep(ctx, time, isAccent);
      } else {
        this.playWoodblock(ctx, time, isAccent);
      }
    }

    playStick(ctx, time, isAccent) {
      // Crisp wooden drumstick click (iReal Pro count-in style)
      const noise = ctx.createBufferSource();
      noise.buffer = this.ensureNoiseBuffer(ctx);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(isAccent ? 2800 : 2300, time);
      bp.Q.setValueAtTime(3.2, time);

      const noiseGain = ctx.createGain();
      noiseGain.gain.setValueAtTime(0.0001, time);
      noiseGain.gain.linearRampToValueAtTime(isAccent ? 0.95 : 0.72, time + 0.0015);
      noiseGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.022);

      const dest = this.getDestination();
      noise.connect(bp);
      bp.connect(noiseGain);
      noiseGain.connect(dest);
      noise.start(time);
      noise.stop(time + 0.025);

      const osc = ctx.createOscillator();
      const bodyGain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(isAccent ? 1680 : 1380, time);
      osc.frequency.exponentialRampToValueAtTime(isAccent ? 1120 : 920, time + 0.022);

      bodyGain.gain.setValueAtTime(0.0001, time);
      bodyGain.gain.linearRampToValueAtTime(isAccent ? 0.65 : 0.45, time + 0.0015);
      bodyGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.028);

      osc.connect(bodyGain);
      bodyGain.connect(dest);
      osc.start(time);
      osc.stop(time + 0.032);
    }

    playHihat(ctx, time, isAccent) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.ensureNoiseBuffer(ctx);
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(6500, time);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.linearRampToValueAtTime(isAccent ? 0.75 : 0.48, time + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + (isAccent ? 0.048 : 0.032));

      noise.connect(hp);
      hp.connect(gain);
      gain.connect(this.getDestination());
      noise.start(time);
      noise.stop(time + 0.055);
    }

    playBeep(ctx, time, isAccent) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(isAccent ? 1760 : 1320, time);

      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.linearRampToValueAtTime(isAccent ? 0.65 : 0.42, time + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.05);

      osc.connect(gain);
      gain.connect(this.getDestination());
      osc.start(time);
      osc.stop(time + 0.055);
    }

    playClick(ctx, time, isAccent) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(isAccent ? 1380 : 920, time);

      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.linearRampToValueAtTime(isAccent ? 0.85 : 0.55, time + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.038);

      osc.connect(gain);
      gain.connect(this.getDestination());
      osc.start(time);
      osc.stop(time + 0.042);
    }

    playWoodblock(ctx, time, isAccent) {
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const gain = ctx.createGain();

      const baseFreq = isAccent ? 1020 : 760;
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(baseFreq, time);
      osc1.frequency.exponentialRampToValueAtTime(baseFreq * 0.86, time + 0.045);

      osc2.type = 'triangle';
      osc2.frequency.setValueAtTime(baseFreq * 1.54, time);

      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.linearRampToValueAtTime(isAccent ? 0.8 : 0.52, time + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.055);

      osc1.connect(gain);
      osc2.connect(gain);
      gain.connect(this.getDestination());

      osc1.start(time);
      osc2.start(time);
      osc1.stop(time + 0.06);
      osc2.stop(time + 0.06);
    }

    playCowbell(ctx, time, isAccent) {
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      osc1.type = 'square';
      osc2.type = 'square';
      const shift = isAccent ? 1.08 : 1.0;
      osc1.frequency.setValueAtTime(545 * shift, time);
      osc2.frequency.setValueAtTime(810 * shift, time);

      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(760 * shift, time);
      filter.Q.setValueAtTime(2.6, time);

      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.linearRampToValueAtTime(isAccent ? 0.55 : 0.36, time + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.09);

      osc1.connect(filter);
      osc2.connect(filter);
      filter.connect(gain);
      gain.connect(this.getDestination());

      osc1.start(time);
      osc2.start(time);
      osc1.stop(time + 0.095);
      osc2.stop(time + 0.095);
    }
  }

  const state = {
    activeScreen: 'normal',
    normalSettings: { ...DEFAULT_NORMAL_SETTINGS },
    normalPlayer: {
      status: 'ready', // ready | countin | playing
      measure: 1,
      beat: 1,
      countInBeat: 0,
      countInTotal: 4,
    },
    songs: [],
    selectedSongId: null,
    songPlayer: {
      status: 'ready', // ready | countin | playing | completed
      resumeMeasure: 1,
      currentMeasure: 1,
      currentBeat: 1,
      countInBeat: 0,
      countInTotal: 4,
    },
    editingSongId: null,
    editReturnScreen: 'song-list',
    editEvents: [],
  };

  const wakeLock = {
    sentinel: null,
    async request() {
      if (
        typeof navigator === 'undefined' ||
        !navigator.wakeLock ||
        typeof navigator.wakeLock.request !== 'function'
      ) {
        return;
      }
      if (this.sentinel) return;
      try {
        const sentinel = await navigator.wakeLock.request('screen');
        if (!engine.isRunning) {
          sentinel.release().catch(() => {});
          return;
        }
        this.sentinel = sentinel;
        sentinel.addEventListener('release', () => {
          if (this.sentinel === sentinel) {
            this.sentinel = null;
          }
        });
      } catch (_) {
        // Ignore Wake Lock errors (e.g., low battery mode or unsupported context)
      }
    },
    release() {
      if (!this.sentinel) return;
      const current = this.sentinel;
      this.sentinel = null;
      current.release().catch(() => {});
    },
  };

  const engine = new MetronomeEngine();

  const el = {
    navTabs: document.querySelectorAll('.nav-tab'),
    screens: {
      normal: document.getElementById('screen-normal'),
      'song-list': document.getElementById('screen-song-list'),
      'player-song': document.getElementById('screen-player-song'),
      'song-edit': document.getElementById('screen-song-edit'),
    },

    // Normal mode
    normalHeroCard: document.getElementById('normal-hero-card'),
    normalStatusBadge: document.getElementById('normal-status-badge'),
    normalBpmValue: document.getElementById('normal-bpm-value'),
    normalHeroUnit: document.getElementById('normal-hero-unit'),
    normalBpmSlider: document.getElementById('normal-bpm-slider'),
    normalBpmDeltaBtns: document.querySelectorAll('[data-bpm-delta]'),
    normalTapBtn: document.getElementById('normal-tap-btn'),
    normalBeatDots: document.getElementById('normal-beat-dots'),
    normalBeatText: document.getElementById('normal-beat-text'),
    normalTimeSignature: document.getElementById('normal-time-signature'),
    normalCountIn: document.getElementById('normal-count-in'),
    normalSound: document.getElementById('normal-sound'),
    normalCountInSound: document.getElementById('normal-countin-sound'),
    normalAccentBtn: document.getElementById('normal-accent-btn'),
    normalStartBtn: document.getElementById('normal-start-btn'),
    normalStopBtn: document.getElementById('normal-stop-btn'),

    // Song list
    addSongBtn: document.getElementById('add-song-btn'),
    importJsonBtn: document.getElementById('import-json-btn'),
    exportSetlistBtn: document.getElementById('export-setlist-btn'),
    importJsonInput: document.getElementById('import-json-input'),
    cloudSyncStatus: document.getElementById('cloud-sync-status'),
    songListFeedback: document.getElementById('song-list-feedback'),
    songListContainer: document.getElementById('song-list-container'),

    // Song player
    songHeroCard: document.getElementById('song-hero-card'),
    songBackBtn: document.getElementById('song-back-btn'),
    songPlayerTitle: document.getElementById('song-player-title'),
    songPlayerEditBtn: document.getElementById('song-player-edit-btn'),
    songStatusBadge: document.getElementById('song-status-badge'),
    songMeasureValue: document.getElementById('song-measure-value'),
    songMeasureUnit: document.getElementById('song-measure-unit'),
    songEndMeasureLabel: document.getElementById('song-end-measure-label'),
    songBeatDots: document.getElementById('song-beat-dots'),
    songBeatText: document.getElementById('song-beat-text'),
    songCurrentBpm: document.getElementById('song-current-bpm'),
    songCurrentTs: document.getElementById('song-current-ts'),
    songCurrentSection: document.getElementById('song-current-section'),
    songNextChangeBody: document.getElementById('song-next-change-body'),
    songPrevMeasureBtn: document.getElementById('song-prev-measure-btn'),
    songStopBtn: document.getElementById('song-stop-btn'),
    songNextMeasureBtn: document.getElementById('song-next-measure-btn'),
    songJumpInput: document.getElementById('song-jump-input'),
    songJumpBtn: document.getElementById('song-jump-btn'),
    songSectionChips: document.getElementById('song-section-chips'),
    songCountIn: document.getElementById('song-count-in'),
    songSound: document.getElementById('song-sound'),
    songCountInSound: document.getElementById('song-countin-sound'),
    songAccentBtn: document.getElementById('song-accent-btn'),
    songStartBtn: document.getElementById('song-start-btn'),

    // Song edit
    editCancelBtn: document.getElementById('edit-cancel-btn'),
    editCancelBottomBtn: document.getElementById('edit-cancel-bottom-btn'),
    editScreenTitle: document.getElementById('edit-screen-title'),
    songEditForm: document.getElementById('song-edit-form'),
    editSongTitle: document.getElementById('edit-song-title'),
    editSongCountIn: document.getElementById('edit-song-countin'),
    editSongEnd: document.getElementById('edit-song-end'),
    addEventBtn: document.getElementById('add-event-btn'),
    editEventsList: document.getElementById('edit-events-list'),
    editFormError: document.getElementById('edit-form-error'),
  };

  function loadNormalSettings() {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.normalSettings);
      if (saved) {
        const parsed = JSON.parse(saved);
        const rawCountIn = Number.parseInt(parsed.countIn, 10);
        state.normalSettings = {
          bpm: clamp(Number.parseInt(parsed.bpm, 10) || 120, 30, 260),
          timeSignature: TIME_SIGNATURES.includes(parsed.timeSignature) ? parsed.timeSignature : '4/4',
          sound: SOUND_TYPES.includes(parsed.sound) ? parsed.sound : 'woodblock',
          countInSound: COUNTIN_SOUND_TYPES.includes(parsed.countInSound) ? parsed.countInSound : 'stick',
          countIn: Number.isFinite(rawCountIn) ? clamp(rawCountIn, 0, 32) : 4,
          accentEnabled: parsed.accentEnabled !== false,
        };
      }
    } catch (_) {
      state.normalSettings = { ...DEFAULT_NORMAL_SETTINGS };
    }
  }

  function saveNormalSettings() {
    try {
      localStorage.setItem(STORAGE_KEYS.normalSettings, JSON.stringify(state.normalSettings));
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  function renderSyncStatus(statusState, message) {
    if (!el.cloudSyncStatus) return;
    el.cloudSyncStatus.classList.remove('is-connecting', 'is-synced', 'is-offline', 'is-error', 'is-local');
    el.cloudSyncStatus.classList.add('is-' + statusState);
    el.cloudSyncStatus.textContent = message;
  }

  function connectCloudSync() {
    const startWithApi = (api) => {
      if (!api || typeof api.startListening !== 'function') return;
      api.startListening({
        getSeedSongs: () => state.songs,
        onSongs: (remoteSongs) => {
          state.songs = remoteSongs.map(normalizeSong);
          saveSongs();
          if (state.activeScreen === 'song-list') {
            renderSongList();
          } else if (state.activeScreen === 'player-song') {
            if (getSelectedSong()) {
              renderSongPlayer();
            } else if (!engine.isRunning) {
              showScreen('song-list');
            }
          }
        },
        onStatus: (statusState, message) => {
          renderSyncStatus(statusState, message);
        },
      });
    };

    if (!window.location.protocol.startsWith('http')) {
      renderSyncStatus('local', 'ローカル保存モード（HTTP配信時にクラウド同期有効）');
      return;
    }

    window.MetoroAppCloudBridge = {
      onReady: (api) => startWithApi(api),
    };

    if (window.MetoroCloudSync) {
      startWithApi(window.MetoroCloudSync);
    }
  }

  function saveSongs() {
    try {
      localStorage.setItem(STORAGE_KEYS.songs, JSON.stringify(state.songs));
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  async function loadInitialSongs() {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.songs);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          state.songs = parsed.map(normalizeSong);
          return;
        }
      }
    } catch (_) {
      // Fall back to preset songs
    }

    if (window.location.protocol.startsWith('http')) {
      try {
        const res = await fetch('../songs/setlist.json', { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          const list = Array.isArray(data) ? data : Array.isArray(data.songs) ? data.songs : [];
          if (list.length > 0) {
            state.songs = list.map(normalizeSong);
            saveSongs();
            return;
          }
        }
      } catch (_) {
        // Fall back to embedded defaults
      }
    }

    state.songs = DEFAULT_SONGS.map(normalizeSong);
    saveSongs();
  }

  function getSelectedSong() {
    return state.songs.find((s) => s.id === state.selectedSongId) || null;
  }

  function stopPlaybackIfRunning() {
    if (!engine.isRunning) return;
    engine.stop(true);
    if (state.normalPlayer.status === 'playing' || state.normalPlayer.status === 'countin') {
      state.normalPlayer.status = 'ready';
      state.normalPlayer.measure = 1;
      state.normalPlayer.beat = 1;
      renderNormalPlayer();
    }
    if (state.songPlayer.status === 'playing' || state.songPlayer.status === 'countin') {
      state.songPlayer.status = 'ready';
      state.songPlayer.resumeMeasure = state.songPlayer.currentMeasure;
      state.songPlayer.currentBeat = 1;
      renderSongPlayer();
    }
  }

  function showScreen(screenName) {
    if (screenName !== state.activeScreen) {
      stopPlaybackIfRunning();
    }
    state.activeScreen = screenName;

    Object.entries(el.screens).forEach(([key, section]) => {
      section.classList.toggle('is-active', key === screenName);
    });

    el.navTabs.forEach((tab) => {
      const target = tab.dataset.screen;
      const isSongGroup =
        target === 'song-list' &&
        (screenName === 'song-list' || screenName === 'player-song' || screenName === 'song-edit');
      tab.classList.toggle('is-active', target === screenName || isSongGroup);
    });

    if (screenName === 'normal') {
      renderNormalPlayer();
    } else if (screenName === 'song-list') {
      renderSongList();
    } else if (screenName === 'player-song') {
      renderSongPlayer();
    }
  }

  function renderBeatDots(container, totalBeats, activeBeat, isActivePlayback, accentEnabled = true) {
    const count = clamp(totalBeats, 1, 16);
    if (container.childElementCount !== count) {
      container.innerHTML = '';
      for (let i = 1; i <= count; i += 1) {
        const dot = document.createElement('span');
        dot.className = 'beat-dot';
        container.appendChild(dot);
      }
    }
    Array.from(container.children).forEach((dot, idx) => {
      dot.classList.toggle('is-accent', accentEnabled && idx === 0);
      dot.classList.toggle('is-active', isActivePlayback && idx + 1 === activeBeat);
    });
  }

  function renderAccentToggle(btnEl, enabled) {
    btnEl.classList.toggle('is-on', enabled);
    btnEl.textContent = enabled ? 'ON' : 'OFF';
    btnEl.setAttribute('aria-pressed', String(enabled));
  }

  function applyStatusBadge(badgeEl, status, extraText = '') {
    badgeEl.classList.remove('is-playing', 'is-countin');
    if (status === 'playing') {
      badgeEl.classList.add('is-playing');
      badgeEl.textContent = extraText || 'PLAYING';
    } else if (status === 'countin') {
      badgeEl.classList.add('is-countin');
      badgeEl.textContent = extraText || 'COUNT IN';
    } else if (status === 'completed') {
      badgeEl.textContent = extraText || 'FINISHED';
    } else {
      badgeEl.textContent = extraText || 'READY';
    }
  }

  function renderNormalPlayer() {
    const s = state.normalSettings;
    const p = state.normalPlayer;
    const { beats } = parseTimeSignature(s.timeSignature);
    const isPlaying = p.status === 'playing' || p.status === 'countin';

    el.normalBpmSlider.value = String(s.bpm);
    el.normalTimeSignature.value = s.timeSignature;
    el.normalCountIn.value = String(s.countIn);
    el.normalSound.value = s.sound;
    el.normalCountInSound.value = s.countInSound;
    renderAccentToggle(el.normalAccentBtn, s.accentEnabled);

    el.normalHeroCard.classList.toggle('is-countin-phase', p.status === 'countin');
    el.normalHeroCard.classList.toggle('is-playing-phase', p.status === 'playing');

    if (p.status === 'countin') {
      el.normalBpmValue.textContent = String(p.countInBeat);
      el.normalHeroUnit.textContent = `COUNT IN (${s.bpm} BPM)`;
      applyStatusBadge(el.normalStatusBadge, 'countin', `COUNT IN (${p.countInBeat}/${p.countInTotal})`);
      renderBeatDots(
        el.normalBeatDots,
        Math.min(p.countInTotal, 16),
        ((p.countInBeat - 1) % 16) + 1,
        true,
        s.accentEnabled
      );
      el.normalBeatText.textContent = `カウントアップ: ${p.countInBeat} / ${p.countInTotal}`;
    } else {
      el.normalBpmValue.textContent = String(s.bpm);
      el.normalHeroUnit.textContent = 'BPM';
      applyStatusBadge(el.normalStatusBadge, p.status);
      const displayBeat = clamp(p.beat, 1, beats);
      renderBeatDots(el.normalBeatDots, beats, displayBeat, p.status === 'playing', s.accentEnabled);
      el.normalBeatText.textContent = `${displayBeat} / ${beats}`;
    }

    el.normalStartBtn.disabled = isPlaying;
    el.normalStopBtn.disabled = !isPlaying;
  }

  function setNormalBpm(newBpm) {
    state.normalSettings.bpm = clamp(Math.round(newBpm), 30, 260);
    saveNormalSettings();
    renderNormalPlayer();
  }

  let tapTimes = [];
  let tapResetTimerId = null;
  let tapPulseTimerId = null;

  function handleTapTempo() {
    const now = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    if (tapTimes.length > 0 && now - tapTimes[tapTimes.length - 1] > 2000) {
      tapTimes = [];
    }
    tapTimes.push(now);
    if (tapTimes.length > 8) {
      tapTimes.shift();
    }

    if (tapTimes.length >= 2) {
      let totalInterval = 0;
      for (let i = 1; i < tapTimes.length; i += 1) {
        totalInterval += tapTimes[i] - tapTimes[i - 1];
      }
      const avgInterval = totalInterval / (tapTimes.length - 1);
      if (avgInterval > 0) {
        setNormalBpm(60000 / avgInterval);
      }
    }

    el.normalTapBtn.classList.add('is-tapped');
    window.clearTimeout(tapPulseTimerId);
    tapPulseTimerId = window.setTimeout(() => {
      el.normalTapBtn.classList.remove('is-tapped');
    }, 120);

    window.clearTimeout(tapResetTimerId);
    tapResetTimerId = window.setTimeout(() => {
      tapTimes = [];
    }, 2000);
  }

  function toggleAccentEnabled() {
    state.normalSettings.accentEnabled = !state.normalSettings.accentEnabled;
    saveNormalSettings();
    renderNormalPlayer();
    if (state.activeScreen === 'player-song') {
      renderSongPlayer();
    }
  }

  function startNormalMetronome() {
    const p = state.normalPlayer;
    const s = state.normalSettings;

    p.status = s.countIn > 0 ? 'countin' : 'playing';
    p.countInBeat = s.countIn > 0 ? 1 : 0;
    p.countInTotal = s.countIn;
    renderNormalPlayer();

    engine.start({
      countInBeats: s.countIn,
      startMeasure: 1,
      endMeasure: null,
      getSound: () => state.normalSettings.sound,
      getCountInSound: () => state.normalSettings.countInSound,
      isAccentEnabled: () => state.normalSettings.accentEnabled,
      getMeasureInfo: () => ({
        bpm: state.normalSettings.bpm,
        timeSignature: state.normalSettings.timeSignature,
        section: '',
      }),
      onBeat: (ev) => {
        if (ev.phase === 'countin') {
          p.status = 'countin';
          p.countInBeat = ev.countInBeat;
          p.countInTotal = ev.countInTotal;
        } else {
          p.status = 'playing';
          p.measure = ev.measure;
          p.beat = ev.beat;
        }
        renderNormalPlayer();
      },
      onStop: () => {
        p.status = 'ready';
        p.measure = 1;
        p.beat = 1;
        renderNormalPlayer();
      },
    });
  }

  function stopNormalMetronome() {
    engine.stop(true);
    state.normalPlayer.status = 'ready';
    state.normalPlayer.measure = 1;
    state.normalPlayer.beat = 1;
    renderNormalPlayer();
  }

  function showListFeedback(message, isError = false) {
    el.songListFeedback.textContent = message;
    el.songListFeedback.classList.toggle('is-error', isError);
    el.songListFeedback.hidden = false;
    window.clearTimeout(showListFeedback.timerId);
    showListFeedback.timerId = window.setTimeout(() => {
      el.songListFeedback.hidden = true;
    }, 4000);
  }

  function downloadJsonFile(filename, data) {
    const blob = new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function renderSongList() {
    el.songListContainer.innerHTML = '';
    if (state.songs.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'card empty-state';
      empty.textContent = '曲が登録されていません。「+ 曲を追加」から作成してください。';
      el.songListContainer.appendChild(empty);
      return;
    }

    state.songs.forEach((song) => {
      const card = document.createElement('div');
      card.className = 'song-card';

      const main = document.createElement('div');
      main.className = 'song-card-main';
      main.addEventListener('click', () => openSongPlayer(song.id));

      const info = document.createElement('div');
      const title = document.createElement('h3');
      title.className = 'song-card-title';
      title.textContent = song.title;

      const firstEv = song.events[0] || { bpm: 120, timeSignature: '4/4' };
      const meta = document.createElement('div');
      meta.className = 'song-card-meta';
      meta.textContent = `変更: ${song.events.length}箇所 ・ 開始 ${firstEv.bpm} BPM (${firstEv.timeSignature}) ・ ${song.endMeasure}小節`;

      info.appendChild(title);
      info.appendChild(meta);

      const openHint = document.createElement('span');
      openHint.className = 'btn btn-primary btn-sm';
      openHint.textContent = '開く';

      main.appendChild(info);
      main.appendChild(openHint);

      const actions = document.createElement('div');
      actions.className = 'song-card-actions';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn-ghost btn-sm';
      editBtn.textContent = '編集';
      editBtn.addEventListener('click', () => openSongEdit(song.id, 'song-list'));

      const exportBtn = document.createElement('button');
      exportBtn.type = 'button';
      exportBtn.className = 'btn btn-ghost btn-sm';
      exportBtn.textContent = 'JSON出力';
      exportBtn.addEventListener('click', () => {
        const safeName = song.title.toLowerCase().replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '') || song.id;
        downloadJsonFile(`${safeName}.json`, toExportSong(song));
      });

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'btn btn-danger btn-sm';
      deleteBtn.textContent = '削除';
      deleteBtn.addEventListener('click', () => {
        if (!window.confirm(`「${song.title}」を削除しますか？`)) return;
        state.songs = state.songs.filter((s) => s.id !== song.id);
        saveSongs();
        renderSongList();
        if (window.MetoroCloudSync && typeof window.MetoroCloudSync.deleteSong === 'function') {
          window.MetoroCloudSync.deleteSong(song.id).catch(() => {
            showListFeedback('クラウドからの削除に失敗しました（権限・通信状況を確認してください）', true);
          });
        }
      });

      actions.appendChild(editBtn);
      actions.appendChild(exportBtn);
      actions.appendChild(deleteBtn);

      card.appendChild(main);
      card.appendChild(actions);
      el.songListContainer.appendChild(card);
    });
  }

  function openSongPlayer(songId) {
    const song = state.songs.find((s) => s.id === songId);
    if (!song) return;

    state.selectedSongId = song.id;
    state.songPlayer = {
      status: 'ready',
      resumeMeasure: 1,
      currentMeasure: 1,
      currentBeat: 1,
      countInBeat: 0,
      countInTotal: song.countIn,
    };
    showScreen('player-song');
  }

  function syncCountInSelect(selectEl, countInValue) {
    if (!selectEl) return;
    const normalized = clamp(Number.parseInt(countInValue, 10) || 0, 0, 32);
    const targetVal = String(normalized);
    Array.from(selectEl.querySelectorAll('option[data-custom="true"]')).forEach((opt) => opt.remove());
    const hasMatch = Array.from(selectEl.options).some((opt) => opt.value === targetVal);
    if (!hasMatch) {
      const customOpt = document.createElement('option');
      customOpt.value = targetVal;
      customOpt.textContent = `${normalized}拍`;
      customOpt.dataset.custom = 'true';
      selectEl.appendChild(customOpt);
    }
    selectEl.value = targetVal;
  }

  function renderSongPlayer() {
    const song = getSelectedSong();
    if (!song) {
      showScreen('song-list');
      return;
    }

    const p = state.songPlayer;
    const isPlaying = p.status === 'playing' || p.status === 'countin';
    const displayMeasure = isPlaying ? p.currentMeasure : p.resumeMeasure;
    const activeEvent = getActiveEventAtMeasure(song, displayMeasure);
    const nextEvent = getNextEventAfterMeasure(song, displayMeasure);
    const { beats } = parseTimeSignature(activeEvent.timeSignature);

    el.songPlayerTitle.textContent = song.title;
    el.songCurrentBpm.textContent = `${activeEvent.bpm} BPM`;
    el.songCurrentTs.textContent = activeEvent.timeSignature;
    el.songCurrentSection.textContent = activeEvent.section || '-';
    el.songJumpInput.max = String(song.endMeasure);
    if (document.activeElement !== el.songJumpInput) {
      el.songJumpInput.value = String(p.resumeMeasure);
    }
    syncCountInSelect(el.songCountIn, song.countIn);
    el.songSound.value = state.normalSettings.sound;
    el.songCountInSound.value = state.normalSettings.countInSound;
    renderAccentToggle(el.songAccentBtn, state.normalSettings.accentEnabled);

    el.songHeroCard.classList.toggle('is-countin-phase', p.status === 'countin');
    el.songHeroCard.classList.toggle('is-playing-phase', p.status === 'playing');

    if (p.status === 'countin') {
      el.songMeasureValue.textContent = String(p.countInBeat);
      el.songMeasureUnit.textContent = 'COUNT IN';
      el.songEndMeasureLabel.textContent = `→ ${p.currentMeasure}小節から開始`;
      applyStatusBadge(el.songStatusBadge, 'countin', `COUNT IN (${p.countInBeat}/${p.countInTotal})`);
      renderBeatDots(
        el.songBeatDots,
        Math.min(p.countInTotal, 16),
        ((p.countInBeat - 1) % 16) + 1,
        true,
        state.normalSettings.accentEnabled
      );
      el.songBeatText.textContent = `カウントアップ: ${p.countInBeat} / ${p.countInTotal}`;
    } else {
      el.songMeasureValue.textContent = String(displayMeasure);
      el.songMeasureUnit.textContent = '小節';
      el.songEndMeasureLabel.textContent = `/ ${song.endMeasure}`;
      applyStatusBadge(el.songStatusBadge, p.status);
      const displayBeat = isPlaying ? clamp(p.currentBeat, 1, beats) : 1;
      renderBeatDots(
        el.songBeatDots,
        beats,
        displayBeat,
        p.status === 'playing',
        state.normalSettings.accentEnabled
      );
      el.songBeatText.textContent = `${displayBeat} / ${beats}`;
    }

    if (nextEvent) {
      const remaining = Math.max(0, nextEvent.measure - displayMeasure);
      el.songNextChangeBody.innerHTML = `
        <div class="next-change-main">
          <span>${nextEvent.measure}小節</span>
          <span>${nextEvent.bpm} BPM</span>
          <span>${nextEvent.timeSignature}</span>
          <span class="section-tag"></span>
        </div>
        <div class="next-change-remaining">あと${remaining}小節</div>
      `;
      el.songNextChangeBody.querySelector('.section-tag').textContent = nextEvent.section || '変更';
    } else {
      const remainingToEnd = Math.max(0, song.endMeasure - displayMeasure + 1);
      el.songNextChangeBody.innerHTML = `
        <div class="next-change-main">
          <span>最終セクション</span>
          <span class="section-tag">終了: ${song.endMeasure}小節</span>
        </div>
        <div class="next-change-remaining">残り${remainingToEnd}小節</div>
      `;
    }

    el.songSectionChips.innerHTML = '';
    song.events.forEach((ev) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'section-chip' + (ev.measure === activeEvent.measure ? ' is-current' : '');
      chip.textContent = `${ev.measure}: ${ev.section || ev.bpm + ' BPM'}`;
      chip.addEventListener('click', () => jumpSongToMeasure(ev.measure));
      el.songSectionChips.appendChild(chip);
    });

    el.songStartBtn.disabled = isPlaying;
    el.songStopBtn.disabled = p.status === 'ready' && p.resumeMeasure === 1;
  }

  function startSongPlayback() {
    const song = getSelectedSong();
    if (!song) return;

    const p = state.songPlayer;
    const startMeasure = clamp(p.resumeMeasure, 1, song.endMeasure);
    p.currentMeasure = startMeasure;
    p.currentBeat = 1;
    p.countInTotal = song.countIn;
    p.countInBeat = song.countIn > 0 ? 1 : 0;
    p.status = song.countIn > 0 ? 'countin' : 'playing';
    renderSongPlayer();

    engine.start({
      countInBeats: song.countIn,
      startMeasure,
      endMeasure: song.endMeasure,
      getSound: () => state.normalSettings.sound,
      getCountInSound: () => state.normalSettings.countInSound,
      isAccentEnabled: () => state.normalSettings.accentEnabled,
      getMeasureInfo: (measure) => getActiveEventAtMeasure(song, measure),
      onBeat: (ev) => {
        if (ev.phase === 'countin') {
          p.status = 'countin';
          p.countInBeat = ev.countInBeat;
          p.countInTotal = ev.countInTotal;
          p.currentMeasure = ev.measure;
        } else {
          p.status = 'playing';
          p.currentMeasure = ev.measure;
          p.currentBeat = ev.beat;
          p.resumeMeasure = ev.measure;
        }
        renderSongPlayer();
      },
      onComplete: () => {
        p.status = 'completed';
        p.resumeMeasure = 1;
        p.currentMeasure = 1;
        p.currentBeat = 1;
        renderSongPlayer();
      },
      onStop: () => {
        p.status = 'ready';
        p.resumeMeasure = 1;
        p.currentMeasure = 1;
        p.currentBeat = 1;
        renderSongPlayer();
      },
    });
  }

  function stopSongPlayback() {
    engine.stop(true);
    state.songPlayer.status = 'ready';
    state.songPlayer.resumeMeasure = 1;
    state.songPlayer.currentMeasure = 1;
    state.songPlayer.currentBeat = 1;
    renderSongPlayer();
  }

  function jumpSongToMeasure(targetMeasure) {
    const song = getSelectedSong();
    if (!song) return;

    const wasPlaying = engine.isRunning;
    if (wasPlaying) {
      engine.stop(true);
    }

    const nextMeasure = clamp(Number.parseInt(targetMeasure, 10) || 1, 1, song.endMeasure);
    state.songPlayer.resumeMeasure = nextMeasure;
    state.songPlayer.currentMeasure = nextMeasure;
    state.songPlayer.currentBeat = 1;
    state.songPlayer.status = 'ready';
    renderSongPlayer();
  }

  function openSongEdit(songId, returnScreen) {
    state.editingSongId = songId;
    state.editReturnScreen = returnScreen;
    el.editFormError.hidden = true;

    if (songId) {
      const song = state.songs.find((s) => s.id === songId);
      if (!song) return;
      el.editScreenTitle.textContent = '曲編集';
      el.editSongTitle.value = song.title;
      el.editSongCountIn.value = String(song.countIn);
      el.editSongEnd.value = String(song.endMeasure);
      state.editEvents = deepClone(song.events);
    } else {
      el.editScreenTitle.textContent = '新規曲作成';
      el.editSongTitle.value = '';
      el.editSongCountIn.value = '4';
      el.editSongEnd.value = '64';
      state.editEvents = [{ measure: 1, section: 'Intro', bpm: 120, timeSignature: '4/4' }];
    }

    renderEditEvents();
    showScreen('song-edit');
  }

  function renderEditEvents() {
    el.editEventsList.innerHTML = '';

    state.editEvents.forEach((ev, idx) => {
      const row = document.createElement('div');
      row.className = 'event-row';

      const measureInput = document.createElement('input');
      measureInput.type = 'number';
      measureInput.min = '1';
      measureInput.value = String(ev.measure);
      measureInput.setAttribute('aria-label', '開始小節');
      measureInput.addEventListener('input', (e) => {
        state.editEvents[idx].measure = Number.parseInt(e.target.value, 10) || 1;
      });

      const bpmInput = document.createElement('input');
      bpmInput.type = 'number';
      bpmInput.min = '20';
      bpmInput.max = '300';
      bpmInput.value = String(ev.bpm);
      bpmInput.setAttribute('aria-label', 'BPM');
      bpmInput.addEventListener('input', (e) => {
        state.editEvents[idx].bpm = Number.parseInt(e.target.value, 10) || 120;
      });

      const tsSelect = document.createElement('select');
      tsSelect.setAttribute('aria-label', '拍子');
      TIME_SIGNATURES.forEach((ts) => {
        const opt = document.createElement('option');
        opt.value = ts;
        opt.textContent = ts;
        if (ts === ev.timeSignature) opt.selected = true;
        tsSelect.appendChild(opt);
      });
      tsSelect.addEventListener('change', (e) => {
        state.editEvents[idx].timeSignature = e.target.value;
      });

      const sectionInput = document.createElement('input');
      sectionInput.type = 'text';
      sectionInput.value = ev.section || '';
      sectionInput.placeholder = 'Aメロ / Solo';
      sectionInput.setAttribute('aria-label', 'セクション名');
      sectionInput.addEventListener('input', (e) => {
        state.editEvents[idx].section = e.target.value;
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn btn-danger btn-sm event-remove-btn';
      removeBtn.textContent = '×';
      removeBtn.title = 'イベントを削除';
      removeBtn.disabled = state.editEvents.length <= 1;
      removeBtn.addEventListener('click', () => {
        if (state.editEvents.length <= 1) return;
        state.editEvents.splice(idx, 1);
        renderEditEvents();
      });

      row.appendChild(measureInput);
      row.appendChild(bpmInput);
      row.appendChild(tsSelect);
      row.appendChild(sectionInput);
      row.appendChild(removeBtn);

      el.editEventsList.appendChild(row);
    });
  }

  function addEditEventRow() {
    const last = state.editEvents[state.editEvents.length - 1] || {
      measure: 1,
      bpm: 120,
      timeSignature: '4/4',
      section: '',
    };
    state.editEvents.push({
      measure: last.measure + 16,
      bpm: last.bpm,
      timeSignature: last.timeSignature,
      section: '',
    });
    renderEditEvents();
  }

  function showEditError(msg) {
    el.editFormError.textContent = msg;
    el.editFormError.hidden = false;
  }

  function handleSaveSong(e) {
    e.preventDefault();
    el.editFormError.hidden = true;

    const title = el.editSongTitle.value.trim();
    if (!title) {
      showEditError('曲名を入力してください。');
      return;
    }

    const countIn = Number.parseInt(el.editSongCountIn.value, 10);
    if (!Number.isFinite(countIn) || countIn < 0 || countIn > 32) {
      showEditError('カウントインは 0〜32 の拍数で指定してください。');
      return;
    }

    const endMeasure = Number.parseInt(el.editSongEnd.value, 10);
    if (!Number.isFinite(endMeasure) || endMeasure < 1) {
      showEditError('終了小節は 1 以上の数値を入力してください。');
      return;
    }

    if (state.editEvents.length === 0) {
      showEditError('イベントを少なくとも1つ追加してください。');
      return;
    }

    const seenMeasures = new Set();
    const cleanedEvents = [];
    for (const ev of state.editEvents) {
      const m = Number.parseInt(ev.measure, 10);
      const bpm = Number.parseInt(ev.bpm, 10);
      if (!Number.isFinite(m) || m < 1) {
        showEditError('開始小節は 1 以上を指定してください。');
        return;
      }
      if (seenMeasures.has(m)) {
        showEditError(`同じ小節番号（${m}小節）が重複しています。`);
        return;
      }
      seenMeasures.add(m);

      if (!Number.isFinite(bpm) || bpm < 20 || bpm > 300) {
        showEditError(`${m}小節の BPM は 20〜300 の範囲で指定してください。`);
        return;
      }

      cleanedEvents.push({
        measure: m,
        section: (ev.section || '').trim(),
        bpm,
        timeSignature: TIME_SIGNATURES.includes(ev.timeSignature) ? ev.timeSignature : '4/4',
      });
    }

    cleanedEvents.sort((a, b) => a.measure - b.measure);

    if (cleanedEvents[0].measure !== 1) {
      showEditError('最初のイベントは 1 小節目に設定してください。');
      return;
    }

    const maxEvMeasure = cleanedEvents[cleanedEvents.length - 1].measure;
    const normalizedEnd = Math.max(endMeasure, maxEvMeasure);

    let savedSong = null;
    if (state.editingSongId) {
      const idx = state.songs.findIndex((s) => s.id === state.editingSongId);
      if (idx !== -1) {
        savedSong = {
          id: state.editingSongId,
          title,
          countIn,
          endMeasure: normalizedEnd,
          events: cleanedEvents,
          createdAt: state.songs[idx].createdAt || Date.now(),
        };
        state.songs[idx] = savedSong;
      }
    } else {
      savedSong = {
        id: generateId(),
        title,
        countIn,
        endMeasure: normalizedEnd,
        events: cleanedEvents,
        createdAt: Date.now(),
      };
      state.songs.push(savedSong);
      state.selectedSongId = savedSong.id;
    }

    saveSongs();
    if (savedSong && window.MetoroCloudSync && typeof window.MetoroCloudSync.saveSong === 'function') {
      window.MetoroCloudSync.saveSong(savedSong).catch(() => {
        showListFeedback('クラウドへの保存に失敗しました（ローカルには保存済みです）', true);
      });
    }

    if (state.editReturnScreen === 'player-song' && state.selectedSongId) {
      openSongPlayer(state.selectedSongId);
    } else {
      showScreen('song-list');
    }
  }

  function handleJsonImport(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result || ''));
        const incomingList = Array.isArray(data)
          ? data
          : Array.isArray(data.songs)
          ? data.songs
          : data && typeof data === 'object' && data.title
          ? [data]
          : null;

        if (!incomingList || incomingList.length === 0) {
          showListFeedback('有効な曲データまたはセットリストJSONではありません。', true);
          return;
        }

        let added = 0;
        let updated = 0;
        const importedSongs = [];
        incomingList.forEach((raw) => {
          const song = normalizeSong(raw);
          const existingIdx = state.songs.findIndex((s) => s.id === song.id);
          if (existingIdx !== -1) {
            song.createdAt = state.songs[existingIdx].createdAt || Date.now();
            state.songs[existingIdx] = song;
            updated += 1;
          } else {
            song.createdAt = Date.now() + importedSongs.length;
            state.songs.push(song);
            added += 1;
          }
          importedSongs.push(song);
        });

        saveSongs();
        renderSongList();
        showListFeedback(`JSONを読み込みました（追加: ${added}件 / 更新: ${updated}件）`);
        if (window.MetoroCloudSync && typeof window.MetoroCloudSync.saveMany === 'function') {
          window.MetoroCloudSync.saveMany(importedSongs).catch(() => {
            showListFeedback('ローカルへ読込済みですがクラウド同期に失敗しました', true);
          });
        }
      } catch (_) {
        showListFeedback('JSONの解析に失敗しました。ファイル形式を確認してください。', true);
      }
    };
    reader.readAsText(file);
  }

  function bindEvents() {
    el.navTabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        showScreen(tab.dataset.screen);
      });
    });

    // Normal mode
    el.normalBpmDeltaBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const delta = Number.parseInt(btn.dataset.bpmDelta, 10) || 0;
        setNormalBpm(state.normalSettings.bpm + delta);
      });
    });
    el.normalBpmSlider.addEventListener('input', (e) => {
      setNormalBpm(Number.parseInt(e.target.value, 10));
    });
    el.normalTapBtn.addEventListener('click', handleTapTempo);
    el.normalTimeSignature.addEventListener('change', (e) => {
      state.normalSettings.timeSignature = e.target.value;
      saveNormalSettings();
      renderNormalPlayer();
    });
    el.normalCountIn.addEventListener('change', (e) => {
      state.normalSettings.countIn = Number.parseInt(e.target.value, 10) || 0;
      saveNormalSettings();
      renderNormalPlayer();
    });
    el.normalSound.addEventListener('change', (e) => {
      state.normalSettings.sound = e.target.value;
      saveNormalSettings();
      renderNormalPlayer();
    });
    el.normalCountInSound.addEventListener('change', (e) => {
      state.normalSettings.countInSound = e.target.value;
      saveNormalSettings();
      renderNormalPlayer();
    });
    el.normalAccentBtn.addEventListener('click', toggleAccentEnabled);
    el.normalStartBtn.addEventListener('click', startNormalMetronome);
    el.normalStopBtn.addEventListener('click', stopNormalMetronome);

    // Song list
    el.addSongBtn.addEventListener('click', () => openSongEdit(null, 'song-list'));
    el.exportSetlistBtn.addEventListener('click', () => {
      downloadJsonFile('setlist.json', { songs: state.songs.map(toExportSong) });
      showListFeedback('setlist.json を出力しました。');
    });
    el.importJsonBtn.addEventListener('click', () => el.importJsonInput.click());
    el.importJsonInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) handleJsonImport(file);
      e.target.value = '';
    });

    // Song player
    el.songBackBtn.addEventListener('click', () => showScreen('song-list'));
    el.songPlayerEditBtn.addEventListener('click', () => {
      if (state.selectedSongId) {
        openSongEdit(state.selectedSongId, 'player-song');
      }
    });
    el.songStartBtn.addEventListener('click', startSongPlayback);
    el.songStopBtn.addEventListener('click', stopSongPlayback);
    el.songPrevMeasureBtn.addEventListener('click', () => {
      jumpSongToMeasure(state.songPlayer.resumeMeasure - 1);
    });
    el.songNextMeasureBtn.addEventListener('click', () => {
      jumpSongToMeasure(state.songPlayer.resumeMeasure + 1);
    });
    el.songJumpBtn.addEventListener('click', () => {
      jumpSongToMeasure(el.songJumpInput.value);
    });
    el.songJumpInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        jumpSongToMeasure(el.songJumpInput.value);
      }
    });
    el.songCountIn.addEventListener('change', (e) => {
      const song = getSelectedSong();
      if (!song) return;
      const nextCountIn = clamp(Number.parseInt(e.target.value, 10) || 0, 0, 32);
      song.countIn = nextCountIn;
      if (state.songPlayer.status === 'ready') {
        state.songPlayer.countInTotal = nextCountIn;
      }
      saveSongs();
      renderSongPlayer();
      if (window.MetoroCloudSync && typeof window.MetoroCloudSync.saveSong === 'function') {
        window.MetoroCloudSync.saveSong(song).catch(() => {
          showListFeedback('クラウドへの保存に失敗しました（ローカルには保存済みです）', true);
        });
      }
    });
    el.songSound.addEventListener('change', (e) => {
      state.normalSettings.sound = e.target.value;
      saveNormalSettings();
    });
    el.songCountInSound.addEventListener('change', (e) => {
      state.normalSettings.countInSound = e.target.value;
      saveNormalSettings();
    });
    el.songAccentBtn.addEventListener('click', toggleAccentEnabled);

    // Song edit
    const cancelEdit = () => {
      if (state.editReturnScreen === 'player-song' && state.selectedSongId) {
        showScreen('player-song');
      } else {
        showScreen('song-list');
      }
    };
    el.editCancelBtn.addEventListener('click', cancelEdit);
    el.editCancelBottomBtn.addEventListener('click', cancelEdit);
    el.addEventBtn.addEventListener('click', addEditEventRow);
    el.songEditForm.addEventListener('submit', handleSaveSong);

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && engine.isRunning) {
        wakeLock.request();
        if (engine.audioCtx && engine.audioCtx.state !== 'running' && typeof engine.audioCtx.resume === 'function') {
          engine.audioCtx.resume().catch(() => {});
        }
      }
    });
  }

  async function init() {
    loadNormalSettings();
    bindEvents();
    renderNormalPlayer();
    await loadInitialSongs();
    renderSongList();
    connectCloudSync();

    if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  init();
})();
