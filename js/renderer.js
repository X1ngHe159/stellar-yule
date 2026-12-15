/*
 * 星穹之树 · 渲染器
 * 原生 WebGL2：HDR 场景缓冲 → 三级泛光 → ACES 色调映射合成。
 * 不依赖任何第三方库，可直接通过 file:// 运行。
 */
(function () {
  'use strict';

  var Yule = window.Yule = window.Yule || {};
  var CONST = Yule.CONST;

  var LAYOUT_TREE = [
    [0, 3, 0],   // aPos
    [1, 3, 3],   // aStart
    [2, 3, 6],   // aColor
    [3, 1, 9],   // aSize
    [4, 4, 10]   // aData
  ];
  var LAYOUT_POINT = [
    [0, 3, 0],   // aPos
    [1, 3, 3],   // aColor
    [2, 1, 6],   // aSize
    [3, 4, 7]    // aData
  ];
  var LAYOUT_RING_LINE = [
    [0, 3, 0],   // aPos
    [1, 3, 3],   // aColor
    [2, 2, 6]    // aExtra
  ];
  var LAYOUT_WISH = [
    [0, 4, 0],   // aSeed
    [1, 3, 4],   // aColor
    [2, 1, 7]    // aSize
  ];
  var LAYOUT_METEOR = [
    [0, 2, 0],   // aPos
    [1, 3, 2]    // aData
  ];

  function U1(gl, p, name, v) {
    var l = p.u[name];
    if (l) gl.uniform1f(l, v);
  }
  function UI(gl, p, name, v) {
    var l = p.u[name];
    if (l) gl.uniform1i(l, v);
  }
  function U2(gl, p, name, a, b) {
    var l = p.u[name];
    if (l) gl.uniform2f(l, a, b);
  }
  function U3(gl, p, name, a, b, c) {
    var l = p.u[name];
    if (l) gl.uniform3f(l, a, b, c);
  }
  function UM(gl, p, name, m) {
    var l = p.u[name];
    if (l) gl.uniformMatrix4fv(l, false, m);
  }

  function Renderer(canvas) {
    this.canvas = canvas;
    var gl = this.gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance'
    });
    if (!gl) {
      throw new Error('WebGL2 is not available on this device.');
    }

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);

    this.maxPointSize = 64;
    try {
      var range = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE);
      if (range && range.length > 1) this.maxPointSize = range[1];
    } catch (e) { /* ignore */ }

    this.hdr = this._detectHDR();
    this.internalFormat = this.hdr ? gl.RGBA16F : gl.RGBA8;
    this.texType = this.hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

    this.programs = {};
    this._initPrograms();

    this.fsVao = gl.createVertexArray();
    this.quadGeom = this._makeVao(
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      [[0, 2, 0]], 2, gl.STATIC_DRAW
    );

    this.targets = null;
    this.bg = null;
    this.bgAspect = 0;

    this.treeGeom = null;
    this.ornamentGeom = null;
    this.galaxyGeom = null;
    this.treeDensity = 1;
    this.ornamentDensity = 1;
    this.galaxyDensity = 1;
    this.ringPointsGeom = null;
    this.ringLinesGeom = null;
    this.starGeom = null;
    this.heroGeom = null;
    this.dustGeom = null;
    this.wishGeom = null;
    this.baseGlowGeom = null;

    this.meteorData = new Float32Array(12 * 6 * 5);
    this.meteorGeom = this._makeVao(this.meteorData, LAYOUT_METEOR, 5, gl.DYNAMIC_DRAW);
  }

  Renderer.prototype._compile = function (type, source, label) {
    var gl = this.gl;
    var shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      var log = gl.getShaderInfoLog(shader) || 'unknown compile error';
      gl.deleteShader(shader);
      throw new Error('Shader compile failed [' + label + ']: ' + log);
    }
    return shader;
  };

  Renderer.prototype._createProgram = function (label, vsSource, fsSource) {
    var gl = this.gl;
    var vs = this._compile(gl.VERTEX_SHADER, vsSource, label + '.vert');
    var fs = this._compile(gl.FRAGMENT_SHADER, fsSource, label + '.frag');
    var program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      var log = gl.getProgramInfoLog(program) || 'unknown link error';
      gl.deleteProgram(program);
      throw new Error('Program link failed [' + label + ']: ' + log);
    }
    var u = {};
    var count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
    for (var i = 0; i < count; i++) {
      var info = gl.getActiveUniform(program, i);
      if (!info) continue;
      var name = info.name.replace(/\[0\]$/, '');
      u[name] = gl.getUniformLocation(program, info.name);
    }
    return { program: program, u: u };
  };

  Renderer.prototype._initPrograms = function () {
    var S = Yule.Shaders;
    var P = this.programs;
    P.bgGen = this._createProgram('bgGen', S.fsVertex, S.bgGenFrag);
    P.bgPass = this._createProgram('bgPass', S.fsVertex, S.bgPassFrag);
    P.tree = this._createProgram('tree', S.treeVertex, S.softFrag);
    P.ornament = this._createProgram('ornament', S.ornamentVertex, S.starShapeFrag);
    P.hero = this._createProgram('hero', S.heroVertex, S.starShapeFrag);
    P.galaxy = this._createProgram('galaxy', S.galaxyVertex, S.softFrag);
    P.bgStars = this._createProgram('bgStars', S.bgStarsVertex, S.softFrag);
    P.ring = this._createProgram('ring', S.ringVertex, S.softFrag);
    P.ringLine = this._createProgram('ringLine', S.ringLineVertex, S.flatColorFrag);
    P.dust = this._createProgram('dust', S.dustVertex, S.softFrag);
    P.baseGlow = this._createProgram('baseGlow', S.baseGlowVertex, S.softFrag);
    P.wish = this._createProgram('wish', S.wishVertex, S.softFrag);
    P.star = this._createProgram('star', S.billboardVertex, S.starFrag);
    P.wave = this._createProgram('wave', S.billboardVertex, S.waveFrag);
    P.meteor = this._createProgram('meteor', S.meteorVertex, S.meteorFrag);
    P.bright = this._createProgram('bright', S.fsVertex, S.brightFrag);
    P.down = this._createProgram('down', S.fsVertex, S.downFrag);
    P.blur = this._createProgram('blur', S.fsVertex, S.blurFrag);
    P.composite = this._createProgram('composite', S.fsVertex, S.compositeFrag);
  };

  Renderer.prototype._detectHDR = function () {
    var gl = this.gl;
    var canFloat = !!(gl.getExtension('EXT_color_buffer_float') ||
      gl.getExtension('EXT_color_buffer_half_float'));
    if (!canFloat) return false;
    var tex = gl.createTexture();
    var fbo = gl.createFramebuffer();
    var ok = false;
    try {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 4, 4, 0, gl.RGBA, gl.HALF_FLOAT, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    } catch (e) {
      ok = false;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(tex);
    // 清掉探测过程中可能留下的错误状态
    while (gl.getError() !== gl.NO_ERROR) { /* noop */ }
    return ok;
  };

  Renderer.prototype._createTarget = function (w, h) {
    var gl = this.gl;
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, this.internalFormat, w, h, 0, gl.RGBA, this.texType, null);

    var fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    var status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(tex);
      throw new Error('Framebuffer is incomplete (status 0x' + status.toString(16) + ').');
    }
    return { fbo: fbo, tex: tex, w: w, h: h };
  };

  Renderer.prototype._deleteTarget = function (t) {
    if (!t) return;
    var gl = this.gl;
    if (t.fbo) gl.deleteFramebuffer(t.fbo);
    if (t.tex) gl.deleteTexture(t.tex);
  };

  Renderer.prototype.resize = function (w, h) {
    w = Math.max(1, w | 0);
    h = Math.max(1, h | 0);
    if (this.targets && this.targets.w === w && this.targets.h === h) return;
    var gl = this.gl;

    if (this.targets) {
      this._deleteTarget(this.targets.scene);
      for (var k = 0; k < this.targets.bloom.length; k++) {
        this._deleteTarget(this.targets.bloom[k].a);
        this._deleteTarget(this.targets.bloom[k].b);
      }
    }

    var bloom = [];
    var bw = w;
    var bh = h;
    for (var i = 0; i < 3; i++) {
      bw = Math.max(1, bw >> 1);
      bh = Math.max(1, bh >> 1);
      bloom.push({
        a: this._createTarget(bw, bh),
        b: this._createTarget(bw, bh),
        w: bw,
        h: bh
      });
    }

    this.targets = {
      w: w,
      h: h,
      scene: this._createTarget(w, h),
      bloom: bloom
    };
  };

  Renderer.prototype.ensureBackground = function (aspect) {
    var gl = this.gl;
    aspect = Math.max(0.1, aspect);
    if (this.bg && Math.abs(aspect - this.bgAspect) / aspect < 0.012) return;

    var MAX = 1024;
    var bw, bh;
    if (aspect >= 1) {
      bw = MAX;
      bh = Math.max(1, Math.round(MAX / aspect));
    } else {
      bh = MAX;
      bw = Math.max(1, Math.round(MAX * aspect));
    }

    if (this.bg) this._deleteTarget(this.bg);
    this.bg = this._createTarget(bw, bh);
    this.bgAspect = aspect;

    var p = this.programs.bgGen;
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bg.fbo);
    gl.viewport(0, 0, bw, bh);
    gl.useProgram(p.program);
    gl.bindVertexArray(this.fsVao);
    U2(gl, p, 'uRes', bw, bh);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };

  Renderer.prototype._makeVao = function (data, layout, stride, usage) {
    var gl = this.gl;
    var vao = gl.createVertexArray();
    var vbo = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, usage);
    var strideBytes = stride * 4;
    for (var i = 0; i < layout.length; i++) {
      var loc = layout[i][0];
      var size = layout[i][1];
      var offset = layout[i][2];
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, strideBytes, offset * 4);
    }
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return { vao: vao, vbo: vbo };
  };

  Renderer.prototype._disposeGeom = function (g) {
    if (!g) return;
    var gl = this.gl;
    if (g.vao) gl.deleteVertexArray(g.vao);
    if (g.vbo) gl.deleteBuffer(g.vbo);
  };

  Renderer.prototype.uploadTree = function (geo) {
    this._disposeGeom(this.treeGeom);
    this._disposeGeom(this.ornamentGeom);
    this.treeGeom = this._makeVao(geo.tree, LAYOUT_TREE, 14, this.gl.STATIC_DRAW);
    this.treeGeom.count = geo.treeCount;
    this.ornamentGeom = this._makeVao(geo.ornament, LAYOUT_POINT, 11, this.gl.STATIC_DRAW);
    this.ornamentGeom.count = geo.ornamentCount;
    this.treeDensity = Math.pow(74000 / Math.max(1, geo.treeCount), 0.35);
    this.ornamentDensity = Math.pow(130 / Math.max(1, geo.ornamentCount), 0.30);
  };

  Renderer.prototype.uploadGalaxy = function (geo) {
    this._disposeGeom(this.galaxyGeom);
    this.galaxyGeom = this._makeVao(geo.data, LAYOUT_POINT, 11, this.gl.STATIC_DRAW);
    this.galaxyGeom.count = geo.count;
    this.galaxyDensity = Math.pow(15000 / Math.max(1, geo.count), 0.35);
  };

  Renderer.prototype.uploadRings = function (geo) {
    this._disposeGeom(this.ringPointsGeom);
    this._disposeGeom(this.ringLinesGeom);
    this.ringPointsGeom = this._makeVao(geo.points, LAYOUT_POINT, 11, this.gl.STATIC_DRAW);
    this.ringPointsGeom.count = geo.pointCount;
    this.ringLinesGeom = this._makeVao(geo.lines, LAYOUT_RING_LINE, 8, this.gl.STATIC_DRAW);
    this.ringLineRanges = geo.lineRanges;
  };

  Renderer.prototype.uploadStars = function (geo) {
    this._disposeGeom(this.starGeom);
    this._disposeGeom(this.heroGeom);
    this.starGeom = this._makeVao(geo.stars, LAYOUT_POINT, 11, this.gl.STATIC_DRAW);
    this.starGeom.count = geo.starCount;
    this.heroGeom = this._makeVao(geo.heroes, LAYOUT_POINT, 11, this.gl.STATIC_DRAW);
    this.heroGeom.count = geo.heroCount;
  };

  Renderer.prototype.uploadDust = function (geo) {
    this._disposeGeom(this.dustGeom);
    this.dustGeom = this._makeVao(geo.data, LAYOUT_POINT, 11, this.gl.STATIC_DRAW);
    this.dustGeom.count = geo.count;
  };

  Renderer.prototype.uploadWish = function (geo) {
    this._disposeGeom(this.wishGeom);
    this.wishGeom = this._makeVao(geo.data, LAYOUT_WISH, 8, this.gl.STATIC_DRAW);
    this.wishGeom.count = geo.count;
  };

  Renderer.prototype.uploadBaseGlow = function (geo) {
    this._disposeGeom(this.baseGlowGeom);
    this.baseGlowGeom = this._makeVao(geo.data, LAYOUT_POINT, 11, this.gl.STATIC_DRAW);
    this.baseGlowGeom.count = geo.count;
  };

  Renderer.prototype._bindTex = function (unit, tex) {
    var gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
  };

  Renderer.prototype._fsPass = function (p) {
    var gl = this.gl;
    gl.useProgram(p.program);
    gl.bindVertexArray(this.fsVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  Renderer.prototype._simplePoints = function (p, geom, view, proj, time, resY, boost) {
    if (!geom || !geom.count) return;
    var gl = this.gl;
    gl.useProgram(p.program);
    gl.bindVertexArray(geom.vao);
    UM(gl, p, 'uView', view);
    UM(gl, p, 'uProj', proj);
    U1(gl, p, 'uTime', time);
    U1(gl, p, 'uResY', resY);
    U1(gl, p, 'uBoost', boost);
    gl.drawArrays(gl.POINTS, 0, geom.count);
  };

  Renderer.prototype._blur = function (src, dst, dx, dy) {
    var gl = this.gl;
    var p = this.programs.blur;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, dst.w, dst.h);
    gl.useProgram(p.program);
    gl.bindVertexArray(this.fsVao);
    this._bindTex(0, src.tex);
    UI(gl, p, 'uTex', 0);
    U2(gl, p, 'uDir', dx / src.w, dy / src.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  Renderer.prototype._down = function (src, dst) {
    var gl = this.gl;
    var p = this.programs.down;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, dst.w, dst.h);
    gl.useProgram(p.program);
    gl.bindVertexArray(this.fsVao);
    this._bindTex(0, src.tex);
    UI(gl, p, 'uTex', 0);
    U2(gl, p, 'uTexel', 1 / src.w, 1 / src.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  Renderer.prototype._drawMeteors = function (meteors, time) {
    if (!meteors || !meteors.length) return;
    var gl = this.gl;
    var buf = this.meteorData;
    var maxVerts = 12 * 6;
    var vcount = 0;

    for (var i = 0; i < meteors.length && vcount + 6 <= maxVerts; i++) {
      var m = meteors[i];
      if (m.age < 0 || m.age >= m.life) continue;
      var hx = m.x + m.vx * m.age;
      var hy = m.y + m.vy * m.age;
      var sp = Math.sqrt(m.vx * m.vx + m.vy * m.vy) || 1;
      var dx = m.vx / sp;
      var dy = m.vy / sp;
      var nx = -dy * m.width;
      var ny = dx * m.width;
      var tx = hx - dx * m.len;
      var ty = hy - dy * m.len;

      var fadeIn = Math.min(1, m.age / 0.07);
      var fadeOut = Math.min(1, Math.max(0, (m.life - m.age) / (m.life * 0.32)));
      var br = m.bright * fadeIn * fadeOut;

      var hxp = hx + nx, hyp = hy + ny;
      var hxm = hx - nx, hym = hy - ny;
      var tailK = 0.16;
      var twx = nx * tailK, twy = ny * tailK;
      var txp = tx + twx, typ = ty + twy;
      var txm = tx - twx, tym = ty - twy;

      var o = vcount * 5;
      buf[o] = hxp; buf[o + 1] = hyp; buf[o + 2] = 0; buf[o + 3] = 1; buf[o + 4] = br;
      buf[o + 5] = hxm; buf[o + 6] = hym; buf[o + 7] = 0; buf[o + 8] = -1; buf[o + 9] = br;
      buf[o + 10] = txp; buf[o + 11] = typ; buf[o + 12] = 1; buf[o + 13] = 1; buf[o + 14] = br;

      buf[o + 15] = txp; buf[o + 16] = typ; buf[o + 17] = 1; buf[o + 18] = 1; buf[o + 19] = br;
      buf[o + 20] = hxm; buf[o + 21] = hym; buf[o + 22] = 0; buf[o + 23] = -1; buf[o + 24] = br;
      buf[o + 25] = txm; buf[o + 26] = tym; buf[o + 27] = 1; buf[o + 28] = -1; buf[o + 29] = br;

      vcount += 6;
    }
    if (!vcount) return;

    var p = this.programs.meteor;
    gl.useProgram(p.program);
    gl.bindVertexArray(this.meteorGeom.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.meteorGeom.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, buf.subarray(0, vcount * 5));
    U1(gl, p, 'uAspect', this.canvas.width / this.canvas.height);
    gl.drawArrays(gl.TRIANGLES, 0, vcount);
  };

  Renderer.prototype.render = function (state) {
    var gl = this.gl;
    var cw = this.canvas.width;
    var ch = this.canvas.height;
    if (cw < 1 || ch < 1) return;
    if (!this.targets || this.targets.w !== cw || this.targets.h !== ch) {
      this.resize(cw, ch);
    }
    this.ensureBackground(cw / ch);

    var P = this.programs;
    var T = this.targets;
    var scene = T.scene;
    var view = state.view;
    var proj = state.proj;
    var time = state.time;
    var resY = ch;
    var pulse = state.pulse || 0;
    var CONST = Yule.CONST;

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);

    /* ---------------- 1. 背景 ---------------- */
    gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fbo);
    gl.viewport(0, 0, scene.w, scene.h);
    var p = P.bgPass;
    gl.useProgram(p.program);
    gl.bindVertexArray(this.fsVao);
    this._bindTex(0, this.bg.tex);
    UI(gl, p, 'uTex', 0);
    U1(gl, p, 'uTime', time);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    /* ---------------- 2. 加色绘制场景 ---------------- */
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE);

    this._simplePoints(P.baseGlow, this.baseGlowGeom, view, proj, time, resY, 1.0 + 0.15 * pulse);
    this._simplePoints(P.bgStars, this.starGeom, view, proj, time, resY, 1.0 + 0.05 * pulse);

    if (this.heroGeom && this.heroGeom.count) {
      p = P.hero;
      gl.useProgram(p.program);
      gl.bindVertexArray(this.heroGeom.vao);
      UM(gl, p, 'uView', view);
      UM(gl, p, 'uProj', proj);
      U1(gl, p, 'uTime', time);
      U1(gl, p, 'uResY', resY);
      U1(gl, p, 'uBoost', 1.0 + 0.12 * pulse);
      gl.drawArrays(gl.POINTS, 0, this.heroGeom.count);
    }

    this._simplePoints(P.galaxy, this.galaxyGeom, view, proj, time, resY, (1.10 + 0.25 * pulse) * this.galaxyDensity);

    /* 星轨细线 */
    if (this.ringLinesGeom && this.ringLineRanges) {
      p = P.ringLine;
      gl.useProgram(p.program);
      gl.bindVertexArray(this.ringLinesGeom.vao);
      UM(gl, p, 'uView', view);
      UM(gl, p, 'uProj', proj);
      U1(gl, p, 'uTime', time);
      U1(gl, p, 'uBoost', 1.0 + 0.25 * pulse);
      for (var r = 0; r < this.ringLineRanges.length; r++) {
        var range = this.ringLineRanges[r];
        gl.drawArrays(gl.LINE_STRIP, range.start, range.count);
      }
    }

    this._simplePoints(P.ring, this.ringPointsGeom, view, proj, time, resY, 1.0 + 0.25 * pulse);
    this._simplePoints(P.dust, this.dustGeom, view, proj, time, resY, 1.0 + 0.20 * pulse);

    /* 树身 */
    if (this.treeGeom && this.treeGeom.count) {
      p = P.tree;
      gl.useProgram(p.program);
      gl.bindVertexArray(this.treeGeom.vao);
      UM(gl, p, 'uView', view);
      UM(gl, p, 'uProj', proj);
      U1(gl, p, 'uTime', time);
      U1(gl, p, 'uResY', resY);
      U1(gl, p, 'uAssemble', state.assemble);
      U1(gl, p, 'uBoost', 0.52 * this.treeDensity * (1.0 + 0.28 * pulse));
      U1(gl, p, 'uTreeYaw', state.treeYaw);
      gl.drawArrays(gl.POINTS, 0, this.treeGeom.count);
    }

    /* 星形挂饰 */
    if (this.ornamentGeom && this.ornamentGeom.count) {
      p = P.ornament;
      gl.useProgram(p.program);
      gl.bindVertexArray(this.ornamentGeom.vao);
      UM(gl, p, 'uView', view);
      UM(gl, p, 'uProj', proj);
      U1(gl, p, 'uTime', time);
      U1(gl, p, 'uResY', resY);
      U1(gl, p, 'uReveal', state.ornamentReveal);
      U1(gl, p, 'uBoost', this.ornamentDensity * (1.0 + 0.45 * pulse));
      U1(gl, p, 'uTreeYaw', state.treeYaw);
      gl.drawArrays(gl.POINTS, 0, this.ornamentGeom.count);
    }

    /* 树顶星 */
    if (state.starReveal > 0.001) {
      p = P.star;
      gl.useProgram(p.program);
      gl.bindVertexArray(this.quadGeom.vao);
      UM(gl, p, 'uView', view);
      UM(gl, p, 'uProj', proj);
      U3(gl, p, 'uCenter', 0, CONST.STAR_Y, 0);
      U1(gl, p, 'uSize', CONST.STAR_SIZE * (0.72 + 0.28 * state.starReveal) * (1.0 + 0.04 * pulse));
      U1(gl, p, 'uTime', time);
      U1(gl, p, 'uReveal', state.starReveal);
      U1(gl, p, 'uPulse', pulse);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    /* 许愿冲击波 */
    if (state.waveActive && state.waveAge < 1.0) {
      p = P.wave;
      gl.useProgram(p.program);
      gl.bindVertexArray(this.quadGeom.vao);
      UM(gl, p, 'uView', view);
      UM(gl, p, 'uProj', proj);
      U3(gl, p, 'uCenter', 0, CONST.STAR_Y, 0);
      U1(gl, p, 'uSize', 3.7);
      U1(gl, p, 'uAge', state.waveAge);
      U3(gl, p, 'uColor', 1.0, 0.78, 0.42);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    /* 许愿粒子 */
    if (state.wishActive && this.wishGeom && this.wishGeom.count) {
      p = P.wish;
      gl.useProgram(p.program);
      gl.bindVertexArray(this.wishGeom.vao);
      UM(gl, p, 'uView', view);
      UM(gl, p, 'uProj', proj);
      U1(gl, p, 'uTime', time);
      U1(gl, p, 'uResY', resY);
      U1(gl, p, 'uElapsed', state.wishElapsed);
      U1(gl, p, 'uWishDuration', CONST.WISH_DURATION);
      U1(gl, p, 'uTreeYaw', state.treeYaw);
      U1(gl, p, 'uTreeH', CONST.TREE_H);
      U1(gl, p, 'uTreeR', CONST.TREE_R);
      U1(gl, p, 'uTreeBaseY', CONST.TREE_BASE_Y);
      U1(gl, p, 'uStarY', CONST.STAR_Y);
      U1(gl, p, 'uBoost', 0.90);
      gl.drawArrays(gl.POINTS, 0, this.wishGeom.count);
    }

    /* 流星 */
    this._drawMeteors(state.meteors, time);

    /* ---------------- 3. 泛光链 ---------------- */
    gl.disable(gl.BLEND);
    var b0 = T.bloom[0], b1 = T.bloom[1], b2 = T.bloom[2];

    gl.bindFramebuffer(gl.FRAMEBUFFER, b0.a.fbo);
    gl.viewport(0, 0, b0.w, b0.h);
    p = P.bright;
    gl.useProgram(p.program);
    gl.bindVertexArray(this.fsVao);
    this._bindTex(0, scene.tex);
    UI(gl, p, 'uTex', 0);
    U2(gl, p, 'uTexel', 1 / scene.w, 1 / scene.h);
    U1(gl, p, 'uThreshold', this.hdr ? 0.65 : 0.42);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    this._blur(b0.a, b0.b, 1, 0);
    this._blur(b0.b, b0.a, 0, 1);

    this._down(b0.a, b1.a);
    this._blur(b1.a, b1.b, 1, 0);
    this._blur(b1.b, b1.a, 0, 1);

    this._down(b1.a, b2.a);
    this._blur(b2.a, b2.b, 1, 0);
    this._blur(b2.b, b2.a, 0, 1);

    /* ---------------- 4. 合成到画布 ---------------- */
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, cw, ch);
    p = P.composite;
    gl.useProgram(p.program);
    gl.bindVertexArray(this.fsVao);
    this._bindTex(0, scene.tex);
    UI(gl, p, 'uScene', 0);
    this._bindTex(1, b0.a.tex);
    UI(gl, p, 'uBloom0', 1);
    this._bindTex(2, b1.a.tex);
    UI(gl, p, 'uBloom1', 2);
    this._bindTex(3, b2.a.tex);
    UI(gl, p, 'uBloom2', 3);
    U2(gl, p, 'uRes', cw, ch);
    U1(gl, p, 'uTime', state.elapsed !== undefined ? state.elapsed : time);
    gl.bindVertexArray(null);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  };

  Renderer.prototype.dispose = function () {
    var gl = this.gl;
    this._disposeGeom(this.treeGeom);
    this._disposeGeom(this.ornamentGeom);
    this._disposeGeom(this.galaxyGeom);
    this._disposeGeom(this.ringPointsGeom);
    this._disposeGeom(this.ringLinesGeom);
    this._disposeGeom(this.starGeom);
    this._disposeGeom(this.heroGeom);
    this._disposeGeom(this.dustGeom);
    this._disposeGeom(this.wishGeom);
    this._disposeGeom(this.baseGlowGeom);
    this._disposeGeom(this.quadGeom);
    this._disposeGeom(this.meteorGeom);
    if (this.targets) {
      this._deleteTarget(this.targets.scene);
      for (var k = 0; k < this.targets.bloom.length; k++) {
        this._deleteTarget(this.targets.bloom[k].a);
        this._deleteTarget(this.targets.bloom[k].b);
      }
    }
    if (this.bg) this._deleteTarget(this.bg);
    if (this.fsVao) gl.deleteVertexArray(this.fsVao);
  };

  Yule.Renderer = Renderer;
})();
