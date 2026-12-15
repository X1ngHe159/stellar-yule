/*
 * 星穹之树 · 场景编排
 * 负责：加载叙事、场景构建、镜头、手势、许愿、流星、自适应渲染与界面状态。
 * 依赖 geometry.js / shaders.js / renderer.js / audio.js，无任何外部资源。
 */
(function () {
  'use strict';

  var doc = document;
  var Yule = window.Yule || null;

  /* ------------------------------------------------------------------ */
  /* 小工具                                                              */
  /* ------------------------------------------------------------------ */
  function $(id) { return doc.getElementById(id); }

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function smoothstep(a, b, x) {
    var t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  }
  function wait(ms) {
    return new Promise(function (resolve) { window.setTimeout(resolve, ms); });
  }
  function nextPaint() {
    return new Promise(function (resolve) {
      if (window.requestAnimationFrame) {
        window.requestAnimationFrame(function () {
          window.requestAnimationFrame(resolve);
        });
      } else {
        window.setTimeout(resolve, 32);
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* 节点与参数                                                          */
  /* ------------------------------------------------------------------ */
  var dom = {
    stage: $('stage'),
    canvas: $('scene'),
    loader: $('loader'),
    loaderFill: $('loader-fill'),
    loaderLabel: $('loader-label'),
    loaderPct: $('loader-pct'),
    loaderBar: $('loader-bar'),
    loaderErrorTitle: $('loader-error-title'),
    loaderErrorText: $('loader-error-text'),
    fatal: $('fatal'),
    reloadBtn: $('reload-btn'),
    soundBtn: $('sound-btn'),
    soundLabel: $('sound-label'),
    wishBtn: $('wish-btn'),
    wishToast: $('wish-toast'),
    guide: $('guide')
  };

  var searchParams = null;
  try { searchParams = new URLSearchParams(window.location.search); } catch (err) { searchParams = null; }
  function param(name) { return searchParams ? searchParams.get(name) : null; }
  function paramFlag(name, fallback) {
    var raw = param(name);
    if (raw === null) return fallback;
    raw = String(raw).toLowerCase();
    return !(raw === '0' || raw === 'false' || raw === 'off' || raw === 'no');
  }
  function paramNumber(name) {
    var raw = param(name);
    if (raw === null) return NaN;
    var n = parseFloat(raw);
    return isFinite(n) ? n : NaN;
  }

  var coarsePointer = false;
  try {
    if (window.matchMedia) coarsePointer = window.matchMedia('(pointer: coarse)').matches;
  } catch (err) { coarsePointer = false; }
  if (!coarsePointer && !window.matchMedia && navigator.maxTouchPoints > 0) coarsePointer = true;

  var QUALITY = {
    high: {
      tree: 126000, ornaments: 168, galaxy: 25000, rings: 5000,
      stars: 12000, heroes: 130, dust: 1500, wish: 230, baseGlow: 1600,
      dpr: 2, maxPixels: 4200000
    },
    mid: {
      tree: 74000, ornaments: 130, galaxy: 15000, rings: 3300,
      stars: 7600, heroes: 85, dust: 950, wish: 190, baseGlow: 1000,
      dpr: 1.75, maxPixels: 4200000
    },
    low: {
      tree: 40000, ornaments: 92, galaxy: 8500, rings: 2000,
      stars: 4200, heroes: 50, dust: 550, wish: 150, baseGlow: 620,
      dpr: 1.3, maxPixels: 4200000
    }
  };

  var qualityName = String(param('quality') || '').toLowerCase();
  if (!QUALITY[qualityName]) qualityName = coarsePointer ? 'mid' : 'high';
  var Q = QUALITY[qualityName];

  var debugScale = paramNumber('scale');
  var debugSeed = paramNumber('seed');
  var DEBUG = {
    quality: qualityName,
    intro: paramFlag('intro', true),
    adaptive: paramFlag('adaptive', true),
    ui: paramFlag('ui', true),
    scale: isFinite(debugScale) ? clamp(debugScale, 0.4, 1) : 1,
    seed: isFinite(debugSeed) && debugSeed !== 0 ? (debugSeed | 0) : 0
  };

  var motionQuery = null;
  try {
    if (window.matchMedia) motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  } catch (err) { motionQuery = null; }
  var reducedMotion = !!(motionQuery && motionQuery.matches);

  /* ------------------------------------------------------------------ */
  /* 镜头与时间常量                                                      */
  /* ------------------------------------------------------------------ */
  var CAM = {
    fov: 42 * Math.PI / 180,
    targetY: 4.05,
    baseYaw: 0.58,
    basePitch: 0.13,
    minPitch: -0.08,
    maxPitch: 1.05,
    minZoom: 0.74,
    maxZoom: 1.55,
    autoSpeed: 0.028,
    idleDelay: 2.6
  };
  var INTRO = {
    yawOffset: -0.95,
    pitch: 0.015,
    zoom: 1.26,
    duration: 5.6
  };
  var ADAPT_MIN = 0.58;
  var WAVE_DURATION = 1.15;
  var WISH_DURATION = 5.2;
  var GAP_SECONDS = 0.45;
  var SENS_YAW = 0.0048;
  var SENS_PITCH = 0.0034;
  var TAP_MOVE = 8;
  var TAP_TIME = 380;
  var STAGE_PAUSE = 70;
  var MIN_LOADER_MS = 1000;
  var FINISH_HOLD = 220;
  var WISH_COOLDOWN = 0.9;

  /* ------------------------------------------------------------------ */
  /* 状态                                                                */
  /* ------------------------------------------------------------------ */
  function makeState() {
    return {
      started: false,
      contextLost: false,
      motion: !reducedMotion,
      cinematic: !reducedMotion && DEBUG.intro,
      elapsed: 0,
      sceneTime: 0,
      introActive: false,
      introT: 0,
      introDur: INTRO.duration,
      intro: {
        startYaw: CAM.baseYaw + INTRO.yawOffset,
        startPitch: INTRO.pitch,
        startZoom: INTRO.zoom
      },
      assemble: 1,
      ornamentReveal: 1,
      starReveal: 1,
      treeYaw: 0.25,
      pulse: 0,
      waveActive: false,
      waveAge: 1,
      wishActive: false,
      wishElapsed: 0,
      wishStartedAt: -10,
      meteors: [],
      meteorTimer: 4,
      renderScale: DEBUG.scale,
      userInteracted: false,
      lastInteract: -10,
      lastFrame: 0
    };
  }
  var state = makeState();

  var screen = {
    cssW: 1,
    cssH: 1,
    canvasW: 1,
    canvasH: 1,
    rawDpr: 1,
    aspect: 1
  };

  var renderer = null;
  var audio = null;
  var booting = false;
  var uiBound = false;
  var rafId = 0;
  var resizePending = false;
  var toastTimer = 0;
  var wishPulseTimer = 0;
  var soundSeq = 0;

  /* ------------------------------------------------------------------ */
  /* 镜头                                                                */
  /* ------------------------------------------------------------------ */
  var viewMat = new Float32Array(16);
  var projMat = new Float32Array(16);
  var eyeVec = [0, 0, 0];
  var targetVec = [0, CAM.targetY, 0];
  var upVec = [0, 1, 0];
  var cam = {
    yaw: CAM.baseYaw,
    pitch: CAM.basePitch,
    zoom: 1,
    targetYaw: CAM.baseYaw,
    targetPitch: CAM.basePitch,
    targetZoom: 1,
    velYaw: 0,
    velPitch: 0
  };

  var renderState = {
    view: viewMat,
    proj: projMat,
    time: 0,
    elapsed: 0,
    assemble: 0,
    ornamentReveal: 0,
    starReveal: 0,
    treeYaw: 0.25,
    pulse: 0,
    waveActive: false,
    waveAge: 1,
    wishActive: false,
    wishElapsed: 0,
    meteors: []
  };

  function baseDistance() {
    var aspect = screen.cssW / Math.max(1, screen.cssH);
    var tanHalf = Math.tan(CAM.fov / 2);
    var fitH = screen.cssH < 540 ? 13.4 : 12.6;
    var fitW = 7.8;
    return Math.max(fitH / (2 * tanHalf), fitW / (2 * tanHalf * Math.max(0.05, aspect)));
  }

  function updateViewProjection() {
    var aspect = screen.cssW / Math.max(1, screen.cssH);
    var dist = Math.max(0.5, baseDistance() * cam.zoom);
    var cp = Math.cos(cam.pitch);
    var sp = Math.sin(cam.pitch);
    eyeVec[0] = Math.sin(cam.yaw) * cp * dist;
    eyeVec[1] = CAM.targetY + sp * dist;
    eyeVec[2] = Math.cos(cam.yaw) * cp * dist;
    targetVec[1] = CAM.targetY;
    Yule.mat4.lookAt(viewMat, eyeVec, targetVec, upVec);
    Yule.mat4.perspective(projMat, CAM.fov, aspect, 0.1, 220);
  }

  /* ------------------------------------------------------------------ */
  /* 屏幕与画布尺寸                                                      */
  /* ------------------------------------------------------------------ */
  function measureScreen() {
    var w = dom.stage ? dom.stage.clientWidth : 0;
    var h = dom.stage ? dom.stage.clientHeight : 0;
    if (!w) w = window.innerWidth || doc.documentElement.clientWidth || 1;
    if (!h) h = window.innerHeight || doc.documentElement.clientHeight || 1;
    screen.cssW = Math.max(1, w);
    screen.cssH = Math.max(1, h);
    screen.aspect = screen.cssW / screen.cssH;
    screen.rawDpr = window.devicePixelRatio || 1;
  }

  function applyCanvasSize() {
    if (!renderer || !dom.canvas) return;
    var dpr = Math.min(screen.rawDpr || 1, Q.dpr);
    var ratio = dpr * state.renderScale;
    var maxRatio = Math.sqrt(Q.maxPixels / (screen.cssW * screen.cssH));
    if (ratio > maxRatio) ratio = maxRatio;
    ratio = Math.max(0.2, ratio);
    var cw = Math.max(2, Math.round(screen.cssW * ratio));
    var ch = Math.max(2, Math.round(screen.cssH * ratio));
    screen.canvasW = cw;
    screen.canvasH = ch;
    if (dom.canvas.width !== cw) dom.canvas.width = cw;
    if (dom.canvas.height !== ch) dom.canvas.height = ch;
    renderer.resize(cw, ch);
  }

  function onResize() {
    if (!dom.stage) return;
    var w = screen.cssW, h = screen.cssH, d = screen.rawDpr;
    measureScreen();
    if (screen.cssW === w && screen.cssH === h && screen.rawDpr === d) return;
    applyCanvasSize();
  }

  function scheduleResize() {
    if (resizePending) return;
    resizePending = true;
    window.requestAnimationFrame(function () {
      resizePending = false;
      onResize();
    });
  }

  /* ------------------------------------------------------------------ */
  /* 加载进度                                                            */
  /* ------------------------------------------------------------------ */
  function setProgress(pct, label) {
    pct = Math.round(clamp(pct, 0, 100));
    if (dom.loaderFill) dom.loaderFill.style.width = pct + '%';
    if (dom.loaderPct) dom.loaderPct.textContent = pct + '%';
    if (dom.loaderBar) dom.loaderBar.setAttribute('aria-valuenow', String(pct));
    if (label && dom.loaderLabel) dom.loaderLabel.textContent = label;
  }

  function showLoadError(title, text) {
    if (!dom.loader) return;
    dom.loader.classList.remove('is-done');
    dom.loader.classList.add('has-error');
    if (dom.loaderErrorTitle) dom.loaderErrorTitle.textContent = title;
    if (dom.loaderErrorText) dom.loaderErrorText.textContent = text;
  }

  function showFatal() {
    state.contextLost = true;
    if (dom.fatal) dom.fatal.hidden = false;
  }

  /* ------------------------------------------------------------------ */
  /* 界面状态                                                            */
  /* ------------------------------------------------------------------ */
  function applySoundUI(on) {
    if (!dom.soundBtn) return;
    on = !!on;
    dom.soundBtn.classList.toggle('is-on', on);
    dom.soundBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (dom.soundLabel) dom.soundLabel.textContent = on ? '关声音' : '开声音';
    dom.soundBtn.title = on ? '关闭星夜环境音' : '开启星夜环境音';
  }

  function markInteraction() {
    if (!state.userInteracted) {
      state.userInteracted = true;
      doc.body.classList.add('has-interacted');
    }
    state.lastInteract = state.elapsed;
  }

  function showToast(text) {
    if (!dom.wishToast) return;
    if (toastTimer) window.clearTimeout(toastTimer);
    dom.wishToast.classList.remove('is-visible');
    dom.wishToast.textContent = '';
    void dom.wishToast.offsetWidth;
    dom.wishToast.textContent = text;
    dom.wishToast.classList.add('is-visible');
    toastTimer = window.setTimeout(function () {
      if (dom.wishToast) dom.wishToast.classList.remove('is-visible');
    }, 2800);
  }

  function triggerWish() {
    if (!state.started || state.contextLost) return;
    var now = state.elapsed;
    if (state.wishActive && (now - state.wishStartedAt) < WISH_COOLDOWN) return;
    markInteraction();
    state.wishActive = true;
    state.wishElapsed = 0;
    state.wishStartedAt = now;
    state.waveActive = true;
    state.waveAge = 0;
    state.pulse = Math.max(state.pulse, 1);

    if (audio && audio.supported) {
      try { audio.wish(); } catch (err) { /* 音频失败不影响画面 */ }
    }

    if (dom.wishBtn) {
      dom.wishBtn.classList.remove('is-pulsing');
      void dom.wishBtn.offsetWidth;
      dom.wishBtn.classList.add('is-pulsing');
      if (wishPulseTimer) window.clearTimeout(wishPulseTimer);
      wishPulseTimer = window.setTimeout(function () {
        if (dom.wishBtn) dom.wishBtn.classList.remove('is-pulsing');
      }, 1400);
    }
    showToast('愿望已寄往星海');
  }

  function onSoundClick() {
    if (!audio || !audio.supported) return;
    markInteraction();
    var seq = ++soundSeq;
    var result;
    try { result = audio.toggle(); } catch (err) { result = Promise.resolve(false); }
    Promise.resolve(result).then(function () {
      if (seq !== soundSeq) return;
      applySoundUI(!!audio.enabled);
    }, function () {
      if (seq !== soundSeq) return;
      applySoundUI(false);
    });
  }

  /* ------------------------------------------------------------------ */
  /* 相机动画                                                            */
  /* ------------------------------------------------------------------ */
  function finishIntro(keepPose) {
    if (!state.introActive) return;
    state.introActive = false;
    if (keepPose) {
      cam.targetYaw = cam.yaw;
      cam.targetPitch = clamp(cam.pitch, CAM.minPitch, CAM.maxPitch);
      cam.targetZoom = cam.zoom;
    } else {
      cam.targetYaw = CAM.baseYaw;
      cam.targetPitch = CAM.basePitch;
      cam.targetZoom = 1;
    }
    cam.velYaw = 0;
    cam.velPitch = 0;
    state.lastInteract = state.elapsed;
  }

  function updateCamera(dt) {
    if (state.introActive) {
      state.introT += dt;
      var k = clamp(state.introT / state.introDur, 0, 1);
      var e = k * k * (3 - 2 * k);
      cam.targetYaw = lerp(state.intro.startYaw, CAM.baseYaw, e);
      cam.targetPitch = lerp(state.intro.startPitch, CAM.basePitch, e);
      cam.targetZoom = lerp(state.intro.startZoom, 1.0, e);
      if (k >= 1) {
        state.introActive = false;
        state.lastInteract = state.elapsed - 3.0;
      }
    } else {
      if (pointers.size === 0) {
        if (Math.abs(cam.velYaw) > 0.002 || Math.abs(cam.velPitch) > 0.002) {
          cam.targetYaw += cam.velYaw * dt;
          cam.targetPitch = clamp(cam.targetPitch + cam.velPitch * dt, CAM.minPitch, CAM.maxPitch);
          var decay = Math.exp(-3.6 * dt);
          cam.velYaw *= decay;
          cam.velPitch *= decay;
        }
        if (state.motion && (state.elapsed - state.lastInteract) > CAM.idleDelay) {
          cam.targetYaw += CAM.autoSpeed * dt;
        }
      }
      cam.targetPitch = clamp(cam.targetPitch, CAM.minPitch, CAM.maxPitch);
      cam.targetZoom = clamp(cam.targetZoom, CAM.minZoom, CAM.maxZoom);
    }

    cam.yaw += (cam.targetYaw - cam.yaw) * (1 - Math.exp(-9.5 * dt));
    cam.pitch += (cam.targetPitch - cam.pitch) * (1 - Math.exp(-9.5 * dt));
    cam.zoom += (cam.targetZoom - cam.zoom) * (1 - Math.exp(-8.0 * dt));
  }

  /* ------------------------------------------------------------------ */
  /* 手势                                                                */
  /* ------------------------------------------------------------------ */
  var pointers = new Map();
  var drag = {
    active: false, id: null, startX: 0, startY: 0, startYaw: 0, startPitch: 0,
    lastX: 0, lastY: 0, lastTime: 0
  };
  var pinch = { active: false, startDist: 1, startZoom: 1 };
  var gesture = null;

  function pointerPair() {
    var list = [];
    pointers.forEach(function (p) { list.push(p); });
    return list;
  }

  function startDragFromPointer(id, p) {
    drag.active = true;
    drag.id = id;
    drag.startX = p.x;
    drag.startY = p.y;
    drag.startYaw = cam.targetYaw;
    drag.startPitch = cam.targetPitch;
    drag.lastX = p.x;
    drag.lastY = p.y;
    drag.lastTime = performance.now();
  }

  function startPinch() {
    var arr = pointerPair();
    if (arr.length < 2) return;
    var dx = arr[0].x - arr[1].x;
    var dy = arr[0].y - arr[1].y;
    pinch.active = true;
    pinch.startDist = Math.max(10, Math.sqrt(dx * dx + dy * dy));
    pinch.startZoom = cam.targetZoom;
    drag.active = false;
    cam.velYaw = 0;
    cam.velPitch = 0;
  }

  function onPointerDown(e) {
    if (!state.started || state.contextLost) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (pointers.size >= 2) return;
    markInteraction();
    finishIntro(true);
    cam.velYaw = 0;
    cam.velPitch = 0;

    var p = { x: e.clientX, y: e.clientY };
    pointers.set(e.pointerId, p);
    try { dom.canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }

    if (pointers.size === 1) {
      gesture = {
        id: e.pointerId, startX: e.clientX, startY: e.clientY,
        startTime: performance.now(), maxMove: 0, multi: false
      };
      startDragFromPointer(e.pointerId, p);
      pinch.active = false;
    } else if (pointers.size === 2) {
      if (gesture) gesture.multi = true;
      startPinch();
    }
    if (e.cancelable) e.preventDefault();
  }

  function onPointerMove(e) {
    if (!state.started || state.contextLost) return;
    var p = pointers.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX;
    p.y = e.clientY;
    state.lastInteract = state.elapsed;

    if (pointers.size === 1 && drag.active && drag.id === e.pointerId) {
      var dx = e.clientX - drag.startX;
      var dy = e.clientY - drag.startY;
      cam.targetYaw = drag.startYaw - dx * SENS_YAW;
      cam.targetPitch = clamp(drag.startPitch + dy * SENS_PITCH, CAM.minPitch, CAM.maxPitch);
      if (gesture) {
        var gx = e.clientX - gesture.startX;
        var gy = e.clientY - gesture.startY;
        var moved = Math.sqrt(gx * gx + gy * gy);
        if (moved > gesture.maxMove) gesture.maxMove = moved;
      }
      var now = performance.now();
      var dtm = (now - drag.lastTime) / 1000;
      if (dtm > 0.001) {
        var stepX = e.clientX - drag.lastX;
        var stepY = e.clientY - drag.lastY;
        var vYaw = -(stepX * SENS_YAW) / dtm;
        var vPitch = (stepY * SENS_PITCH) / dtm;
        cam.velYaw += (clamp(vYaw, -4, 4) - cam.velYaw) * 0.35;
        cam.velPitch += (clamp(vPitch, -2, 2) - cam.velPitch) * 0.35;
      }
      drag.lastX = e.clientX;
      drag.lastY = e.clientY;
      drag.lastTime = now;
    } else if (pointers.size === 2 && pinch.active) {
      var arr = pointerPair();
      var ddx = arr[0].x - arr[1].x;
      var ddy = arr[0].y - arr[1].y;
      var dist = Math.max(10, Math.sqrt(ddx * ddx + ddy * ddy));
      cam.targetZoom = clamp(pinch.startZoom * (pinch.startDist / dist), CAM.minZoom, CAM.maxZoom);
      if (gesture) {
        gesture.multi = true;
        gesture.maxMove = 999;
      }
    }
    if (e.cancelable) e.preventDefault();
  }

  function endPointer(e, cancelled) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    try {
      if (dom.canvas.hasPointerCapture && dom.canvas.hasPointerCapture(e.pointerId)) {
        dom.canvas.releasePointerCapture(e.pointerId);
      }
    } catch (err) { /* ignore */ }

    if (pointers.size === 1) {
      // 双指变单指：无缝继续拖动
      pinch.active = false;
      if (gesture) gesture.multi = true;
      var remainingId = null;
      var remainingPoint = null;
      pointers.forEach(function (val, key) { remainingId = key; remainingPoint = val; });
      if (remainingPoint) {
        startDragFromPointer(remainingId, remainingPoint);
        cam.velYaw = 0;
        cam.velPitch = 0;
      }
    } else if (pointers.size === 0) {
      var wasTap = false;
      if (!cancelled && gesture && !gesture.multi && gesture.id === e.pointerId) {
        var elapsedTap = performance.now() - gesture.startTime;
        if (elapsedTap <= TAP_TIME && gesture.maxMove <= TAP_MOVE) wasTap = true;
      }
      drag.active = false;
      pinch.active = false;
      if (wasTap) {
        cam.velYaw = 0;
        cam.velPitch = 0;
        triggerWish();
      } else if (performance.now() - drag.lastTime > 120) {
        cam.velYaw = 0;
        cam.velPitch = 0;
      }
      gesture = null;
      state.lastInteract = state.elapsed;
    }
  }

  function onPointerUp(e) { endPointer(e, false); }
  function onPointerCancel(e) { endPointer(e, true); }

  function onWheel(e) {
    if (!state.started || state.contextLost) return;
    e.preventDefault();
    finishIntro(true);
    markInteraction();
    cam.velYaw = 0;
    cam.velPitch = 0;
    var delta = e.deltaY;
    if (e.deltaMode === 1) delta *= 16;
    else if (e.deltaMode === 2) delta *= screen.cssH;
    cam.targetZoom = clamp(cam.targetZoom * Math.exp(delta * 0.0009), CAM.minZoom, CAM.maxZoom);
  }

  function onKeyDown(e) {
    if (!state.started || state.contextLost) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var target = e.target || {};
    var tag = (target.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return;

    var k = e.key;
    var isMove = (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'ArrowUp' || k === 'ArrowDown');
    var isZoom = (k === '+' || k === '=' || k === 'Add' || k === '-' || k === '_' || k === 'Subtract');
    var isWish = (k === 'w' || k === 'W');
    var isSound = (k === 'm' || k === 'M');
    if (!isMove && !isZoom && !isWish && !isSound) return;

    e.preventDefault();
    if (isSound) {
      if (!e.repeat) onSoundClick();
      return;
    }

    finishIntro(true);
    markInteraction();
    cam.velYaw = 0;
    cam.velPitch = 0;
    if (k === 'ArrowLeft') cam.targetYaw -= 0.14;
    else if (k === 'ArrowRight') cam.targetYaw += 0.14;
    else if (k === 'ArrowUp') cam.targetPitch = clamp(cam.targetPitch + 0.08, CAM.minPitch, CAM.maxPitch);
    else if (k === 'ArrowDown') cam.targetPitch = clamp(cam.targetPitch - 0.08, CAM.minPitch, CAM.maxPitch);
    else if (k === '+' || k === '=' || k === 'Add') cam.targetZoom = clamp(cam.targetZoom * 0.88, CAM.minZoom, CAM.maxZoom);
    else if (k === '-' || k === '_' || k === 'Subtract') cam.targetZoom = clamp(cam.targetZoom * 1.14, CAM.minZoom, CAM.maxZoom);
    else if (isWish && !e.repeat) triggerWish();
  }

  function onContextMenu(e) {
    if (state.started) e.preventDefault();
  }

  function onMotionPreferenceChange() {
    var reduced = !!(motionQuery && motionQuery.matches);
    state.motion = !reduced;
    if (!state.motion) {
      if (state.introActive) finishIntro(true);
      state.meteors.length = 0;
      state.meteorTimer = 3.5;
      state.lastInteract = state.elapsed;
    } else {
      state.lastInteract = state.elapsed;
      if (!state.started) state.cinematic = DEBUG.intro;
    }
  }

  function bindContextEvents() {
    if (!dom.canvas) return;
    dom.canvas.addEventListener('webglcontextlost', function (ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      showFatal();
    }, false);
    dom.canvas.addEventListener('webglcontextrestored', function () {
      window.location.reload();
    }, false);
  }

  /* ------------------------------------------------------------------ */
  /* 界面事件绑定                                                        */
  /* ------------------------------------------------------------------ */
  function setupUI() {
    if (uiBound) return;
    uiBound = true;

    if (!DEBUG.ui) doc.body.classList.add('no-ui');
    if (dom.guide) {
      dom.guide.textContent = coarsePointer
        ? '单指环绕，双指缩放，轻点许愿'
        : '拖动环绕，滚轮远近，轻点许愿';
    }

    if (!audio || !audio.supported) {
      if (dom.soundBtn) {
        dom.soundBtn.disabled = true;
        dom.soundBtn.setAttribute('aria-pressed', 'false');
        dom.soundBtn.title = '此浏览器不支持环境音';
      }
      if (dom.soundLabel) dom.soundLabel.textContent = '无声音';
    } else {
      applySoundUI(false);
      if (dom.soundBtn) dom.soundBtn.addEventListener('click', onSoundClick);
    }

    if (dom.wishBtn) {
      dom.wishBtn.addEventListener('click', function () { triggerWish(); });
    }
    if (dom.reloadBtn) {
      dom.reloadBtn.addEventListener('click', function () { window.location.reload(); });
    }

    if (dom.canvas) {
      dom.canvas.addEventListener('pointerdown', onPointerDown, false);
      dom.canvas.addEventListener('pointermove', onPointerMove, false);
      dom.canvas.addEventListener('pointerup', onPointerUp, false);
      dom.canvas.addEventListener('pointercancel', onPointerCancel, false);
      dom.canvas.addEventListener('wheel', onWheel, { passive: false });
      dom.canvas.addEventListener('contextmenu', onContextMenu, false);
    }

    window.addEventListener('keydown', onKeyDown, false);
    window.addEventListener('resize', scheduleResize, false);
    window.addEventListener('orientationchange', scheduleResize, false);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', scheduleResize);
    }
    if (window.ResizeObserver && dom.stage) {
      try { new ResizeObserver(scheduleResize).observe(dom.stage); } catch (err) { /* ignore */ }
    }

    if (motionQuery) {
      try {
        if (motionQuery.addEventListener) motionQuery.addEventListener('change', onMotionPreferenceChange);
        else if (motionQuery.addListener) motionQuery.addListener(onMotionPreferenceChange);
      } catch (err) { /* ignore */ }
    }
    doc.addEventListener('visibilitychange', function () {
      if (!doc.hidden) state.lastFrame = 0;
    }, false);
  }

  /* ------------------------------------------------------------------ */
  /* 自适应分辨率                                                        */
  /* ------------------------------------------------------------------ */
  var adapt = { ema: 1 / 60, timer: 0, upTimer: 0 };
  function resetAdaptive() {
    adapt.ema = 1 / 60;
    adapt.timer = 0;
    adapt.upTimer = 0;
  }

  function updateAdaptive(raw) {
    if (!DEBUG.adaptive || state.contextLost || state.elapsed < 3.0) return;
    if (!(raw > 0) || raw > GAP_SECONDS) return;
    adapt.ema += (raw - adapt.ema) * 0.06;
    adapt.timer += raw;
    if (adapt.timer < 1.25) return;

    var ms = adapt.ema * 1000;
    if (ms > 27 && state.renderScale > ADAPT_MIN) {
      state.renderScale = Math.max(ADAPT_MIN, state.renderScale - 0.12);
      applyCanvasSize();
      resetAdaptive();
    } else if (ms < 16.9 && state.renderScale < 1) {
      adapt.upTimer += adapt.timer;
      if (adapt.upTimer > 4.5) {
        state.renderScale = Math.min(1, state.renderScale + 0.06);
        applyCanvasSize();
        resetAdaptive();
      } else {
        adapt.timer = 0;
      }
    } else {
      adapt.upTimer = 0;
      adapt.timer = 0;
    }
  }

  /* ------------------------------------------------------------------ */
  /* 流星                                                                */
  /* ------------------------------------------------------------------ */
  function spawnMeteor(delay) {
    if (!state.motion) return;
    var d = (typeof delay === 'number' && isFinite(delay)) ? Math.max(0, delay) : 0;
    var aspect = screen.cssW / Math.max(1, screen.cssH);
    var dir = Math.random() < 0.5 ? 1 : -1;
    var angle = (18 + Math.random() * 24) * Math.PI / 180;
    var speed = 0.62 + Math.random() * 0.5;
    var vx = dir * Math.cos(angle) * speed;
    var vy = Math.sin(angle) * speed;
    var x0 = dir > 0
      ? (-0.08 + Math.random() * aspect * 0.5)
      : (aspect * 1.08 - Math.random() * aspect * 0.5);
    var y0 = 0.03 + Math.random() * 0.34;
    var life = 1.05 + Math.random() * 0.9;
    state.meteors.push({
      x: x0, y: y0, vx: vx, vy: vy,
      age: -d, life: life + d,
      len: 0.13 + Math.random() * 0.12,
      width: 0.0024 + Math.random() * 0.0024,
      bright: 0.40 + Math.random() * 0.32
    });
  }

  function updateMeteors(dt) {
    var list = state.meteors;
    for (var i = list.length - 1; i >= 0; i--) {
      list[i].age += dt;
      if (list[i].age >= list[i].life) list.splice(i, 1);
    }
    if (!state.motion) {
      list.length = 0;
      state.meteorTimer = 3.5;
      return;
    }
    if (state.cinematic || state.introActive) {
      state.meteorTimer = Math.max(state.meteorTimer, 1.8);
      return;
    }
    state.meteorTimer -= dt;
    if (state.meteorTimer <= 0) {
      if (list.length < 12) {
        spawnMeteor(0);
        if (Math.random() < 0.18 && list.length < 12) {
          spawnMeteor(0.18 + Math.random() * 0.22);
        }
      }
      state.meteorTimer = 2.6 + Math.random() * 5.2;
    }
  }

  /* ------------------------------------------------------------------ */
  /* 每帧更新                                                            */
  /* ------------------------------------------------------------------ */
  function updateScene(dt) {
    updateCamera(dt);

    if (state.cinematic) {
      var a = clamp((state.elapsed - 0.2) / 4.2, 0, 1);
      state.assemble = a;
      state.ornamentReveal = smoothstep(0.72, 0.98, a);
      state.starReveal = smoothstep(0.80, 1.0, a);
      if (a >= 1) {
        state.cinematic = false;
        state.assemble = 1;
        state.ornamentReveal = 1;
        state.starReveal = 1;
      }
    } else {
      state.assemble = 1;
      state.ornamentReveal = 1;
      state.starReveal = 1;
    }

    state.treeYaw = 0.25 + state.sceneTime * 0.021;

    if (state.pulse > 0) {
      state.pulse *= Math.exp(-1.15 * dt);
      if (state.pulse < 0.001) state.pulse = 0;
    }
    if (state.waveActive) {
      state.waveAge += dt / WAVE_DURATION;
      if (state.waveAge >= 1) {
        state.waveAge = 1;
        state.waveActive = false;
      }
    }
    if (state.wishActive) {
      state.wishElapsed += dt;
      if (state.wishElapsed >= WISH_DURATION) {
        state.wishElapsed = WISH_DURATION;
        state.wishActive = false;
      }
    }
    updateMeteors(dt);
  }

  function syncRenderState() {
    renderState.time = state.sceneTime;
    renderState.elapsed = state.elapsed;
    renderState.assemble = state.assemble;
    renderState.ornamentReveal = state.ornamentReveal;
    renderState.starReveal = state.starReveal;
    renderState.treeYaw = state.treeYaw;
    renderState.pulse = state.pulse;
    renderState.waveActive = state.waveActive;
    renderState.waveAge = state.waveAge;
    renderState.wishActive = state.wishActive;
    renderState.wishElapsed = state.wishElapsed;
    renderState.meteors = state.meteors;
  }

  function prepareScene() {
    state.motion = !(motionQuery && motionQuery.matches);
    state.cinematic = state.motion && DEBUG.intro;
    state.elapsed = 0;
    state.sceneTime = 0;
    state.lastFrame = 0;
    state.introActive = false;
    state.introT = 0;
    state.introDur = INTRO.duration;
    state.intro.startYaw = CAM.baseYaw + INTRO.yawOffset;
    state.intro.startPitch = INTRO.pitch;
    state.intro.startZoom = INTRO.zoom;
    state.pulse = 0;
    state.waveActive = false;
    state.waveAge = 1;
    state.wishActive = false;
    state.wishElapsed = 0;
    state.wishStartedAt = -10;
    state.meteors.length = 0;
    state.meteorTimer = 3.2 + Math.random() * 3.0;
    state.treeYaw = 0.25;
    state.userInteracted = false;
    state.lastInteract = state.cinematic ? 0 : -10;
    resetAdaptive();
    if (doc.body) doc.body.classList.remove('has-interacted');
    cam.velYaw = 0;
    cam.velPitch = 0;

    if (state.cinematic) {
      state.introActive = true;
      state.assemble = 0;
      state.ornamentReveal = 0;
      state.starReveal = 0;
      cam.yaw = cam.targetYaw = state.intro.startYaw;
      cam.pitch = cam.targetPitch = state.intro.startPitch;
      cam.zoom = cam.targetZoom = state.intro.startZoom;
    } else {
      state.assemble = 1;
      state.ornamentReveal = 1;
      state.starReveal = 1;
      cam.yaw = cam.targetYaw = CAM.baseYaw;
      cam.pitch = cam.targetPitch = CAM.basePitch;
      cam.zoom = cam.targetZoom = 1;
    }

    updateViewProjection();
    syncRenderState();
    renderer.render(renderState);
  }

  function frame(now) {
    rafId = 0;
    if (!state.started || state.contextLost) return;

    var raw = state.lastFrame ? (now - state.lastFrame) / 1000 : 1 / 60;
    state.lastFrame = now;
    if (!(raw > 0)) raw = 1 / 60;
    var gap = raw > GAP_SECONDS;
    var step = gap ? 1 / 60 : raw;
    var dt = Math.min(step, 0.05);

    state.elapsed += dt;
    if (state.motion) state.sceneTime += dt;

    try {
      updateScene(dt);
      if (!gap) updateAdaptive(raw);
      updateViewProjection();
      syncRenderState();
      renderer.render(renderState);
    } catch (err) {
      console.error('[星穹之树] 渲染中断：', err);
      showFatal();
      return;
    }
    rafId = window.requestAnimationFrame(frame);
  }

  /* ------------------------------------------------------------------ */
  /* 启动                                                                */
  /* ------------------------------------------------------------------ */
  async function stage(label, pct, fn) {
    setProgress(pct, label);
    await nextPaint();
    await wait(STAGE_PAUSE);
    fn();
  }

  function exposeDebug() {
    window.__YULE__ = {
      state: state,
      cam: cam,
      camera: CAM,
      renderer: renderer,
      audio: audio,
      screen: screen,
      quality: Q,
      qualityName: qualityName,
      debug: DEBUG,
      renderState: renderState,
      triggerWish: triggerWish,
      finishIntro: finishIntro,
      spawnMeteor: spawnMeteor
    };
  }

  function beginScene() {
    state.started = true;
    state.lastFrame = 0;
    doc.body.classList.add('is-ready');
    if (dom.loader) {
      dom.loader.classList.add('is-done');
      dom.loader.setAttribute('aria-hidden', 'true');
      window.setTimeout(function () {
        if (dom.loader) dom.loader.style.display = 'none';
      }, 1750);
    }
    rafId = window.requestAnimationFrame(frame);
    exposeDebug();
  }

  async function boot() {
    if (booting) return;
    booting = true;
    var bootStart = performance.now();

    try {
      if (!Yule || !Yule.Geometry || !Yule.Shaders || !Yule.Renderer || !Yule.CosmicAudio || !Yule.mat4) {
        throw new Error('Scene modules failed to load.');
      }
      WISH_DURATION = (Yule.CONST && Yule.CONST.WISH_DURATION) || 5.2;
      measureScreen();
      audio = new Yule.CosmicAudio();
      setupUI();

      var baseSeed = DEBUG.seed || (Yule.CONST && Yule.CONST.SEED) || 20261225;
      var rand = Yule.mulberry32(baseSeed);

      await stage('唤醒深空', 8, function () {
        renderer = new Yule.Renderer(dom.canvas);
        bindContextEvents();
        measureScreen();
        applyCanvasSize();
      });

      await stage('铺开星海', 28, function () {
        var stars = Yule.Geometry.buildStars(Q.stars, Q.heroes, rand);
        renderer.uploadStars(stars);
        var base = Yule.Geometry.buildBaseGlow(Q.baseGlow, rand);
        renderer.uploadBaseGlow(base);
      });

      await stage('播撒群星', 43, function () {
        var dust = Yule.Geometry.buildDust(Q.dust, rand);
        renderer.uploadDust(dust);
        var wish = Yule.Geometry.buildWish(Q.wish, rand);
        renderer.uploadWish(wish);
      });

      await stage('旋起星系', 61, function () {
        var galaxy = Yule.Geometry.buildGalaxy(Q.galaxy, rand);
        renderer.uploadGalaxy(galaxy);
        var rings = Yule.Geometry.buildRings(Q.rings, rand);
        renderer.uploadRings(rings);
      });

      await stage('编织树身', 85, function () {
        var tree = Yule.Geometry.buildTree(Q.tree, Q.ornaments, rand);
        renderer.uploadTree(tree);
      });

      await stage('点亮树顶星', 97, function () {
        prepareScene();
      });

      setProgress(100, '星树已成');
      await nextPaint();
      var finalShownAt = performance.now();
      var remain = Math.max(0, MIN_LOADER_MS - (performance.now() - bootStart));
      if (remain > 0) await wait(remain);
      var age100 = performance.now() - finalShownAt;
      if (age100 < FINISH_HOLD) await wait(FINISH_HOLD - age100);
      await nextPaint();
      beginScene();
    } catch (err) {
      console.error('[星穹之树] 启动失败：', err);
      showLoadError(
        '这台设备暂时无法显示星河',
        '需要支持 WebGL2 的浏览器。请使用较新版本的 Chrome、Safari 或 Edge，并确认已开启硬件加速，然后重新打开本页。'
      );
    }
  }

  boot();
})();
