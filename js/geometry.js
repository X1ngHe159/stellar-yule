/*
 * 星穹之树 · 几何生成
 * 所有星辰、枝叶、星系、星轨都由固定种子在本地生成，不加载任何外部资源。
 * 坐标约定：Y 轴向上，树顶约在 y = 7.6，星系盘位于 y ≈ 0 平面。
 */
(function () {
  'use strict';

  var Yule = window.Yule = window.Yule || {};
  var TAU = Math.PI * 2;
  Yule.TAU = TAU;

  var CONST = Yule.CONST = {
    TREE_H: 7.0,
    TREE_R: 2.78,
    TREE_BASE_Y: 0.14,
    STAR_Y: 7.62,
    STAR_SIZE: 1.55,
    WISH_DURATION: 5.2,
    SEED: 20261225
  };

  var STRIDES = Yule.STRIDES = {
    tree: 14,      // pos3 start3 color3 size1 data4
    ornament: 11,  // pos3 color3 size1 data4
    point: 11,     // pos3 color3 size1 data4
    ringLine: 8,   // pos3 color3 extra2
    wish: 8,       // seed4 color3 size1
    meteor: 5      // pos2 data3
  };

  /* ------------------------------------------------------------------ */
  /* 数学与随机                                                          */
  /* ------------------------------------------------------------------ */

  function clamp(x, a, b) {
    return x < a ? a : (x > b ? b : x);
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  // 支持 a > b 的反向平滑曲线，便于表达“越靠近中心越亮”。
  function smoothstep(a, b, x) {
    var t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  }

  Yule.clamp = clamp;
  Yule.lerp = lerp;
  Yule.smoothstep = smoothstep;

  Yule.mulberry32 = function (seed) {
    var a = (seed >>> 0);
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  // Box-Muller，截断到 ±2.6 个标准差，避免偶发离群点破坏构图。
  function gauss(rand) {
    var u = 0;
    var v = 0;
    while (u === 0) u = rand();
    while (v === 0) v = rand();
    var g = Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
    return g > 2.6 ? 2.6 : (g < -2.6 ? -2.6 : g);
  }

  Yule.gauss = gauss;

  // 列主序矩阵（WebGL 约定）。
  Yule.mat4 = {
    perspective: function (out, fovY, aspect, near, far) {
      var f = 1 / Math.tan(fovY / 2);
      var nf = 1 / (near - far);
      out[0] = f / aspect; out[1] = 0; out[2] = 0; out[3] = 0;
      out[4] = 0; out[5] = f; out[6] = 0; out[7] = 0;
      out[8] = 0; out[9] = 0; out[10] = (far + near) * nf; out[11] = -1;
      out[12] = 0; out[13] = 0; out[14] = 2 * far * near * nf; out[15] = 0;
      return out;
    },
    lookAt: function (out, eye, center, up) {
      var zx = eye[0] - center[0];
      var zy = eye[1] - center[1];
      var zz = eye[2] - center[2];
      var zl = Math.sqrt(zx * zx + zy * zy + zz * zz) || 1;
      zx /= zl; zy /= zl; zz /= zl;

      var xx = up[1] * zz - up[2] * zy;
      var xy = up[2] * zx - up[0] * zz;
      var xz = up[0] * zy - up[1] * zx;
      var xl = Math.sqrt(xx * xx + xy * xy + xz * xz) || 1;
      xx /= xl; xy /= xl; xz /= xl;

      var yx = zy * xz - zz * xy;
      var yy = zz * xx - zx * xz;
      var yz = zx * xy - zy * xx;

      out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
      out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
      out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
      out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
      out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
      out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
      out[15] = 1;
      return out;
    }
  };

  /* ------------------------------------------------------------------ */
  /* 圣诞树                                                              */
  /* ------------------------------------------------------------------ */

  var TREE_SHELL_T0 = 0.80;
  var TREE_SHELL_SPAN = 5.92; // 0.80 → 6.72

  function treeEnvelope(t) {
    t = clamp(t, 0, 1);
    return CONST.TREE_R * Math.pow(1 - t, 0.94) * (0.93 + 0.05 * Math.sin(19 * t + 0.6)) + 0.035;
  }

  function envelopeAtY(y) {
    return treeEnvelope((y - TREE_SHELL_T0) / TREE_SHELL_SPAN);
  }

  var GARLANDS = [
    { turns: 2.55, base: 0.32, colA: [1.00, 0.72, 0.30], colB: [1.00, 0.92, 0.72], sizeMul: 1.00 },
    { turns: 2.55, base: 2.42, colA: [0.36, 0.72, 1.00], colB: [0.80, 0.94, 1.00], sizeMul: 0.92 },
    { turns: 2.32, base: 4.52, colA: [1.00, 0.58, 0.46], colB: [1.00, 0.80, 0.84], sizeMul: 0.90 }
  ];

  var ORNAMENT_COLORS = [
    [1.00, 0.76, 0.36], // 香槟金
    [0.52, 0.82, 1.00], // 冰蓝
    [1.00, 0.50, 0.72], // 星云玫瑰
    [1.00, 0.93, 0.82]  // 月白
  ];

  function putTree(arr, off, x, y, z, sx, sy, sz, r, g, b, size,
                   phase, twSpeed, delay, twAmp) {
    arr[off] = x; arr[off + 1] = y; arr[off + 2] = z;
    arr[off + 3] = sx; arr[off + 4] = sy; arr[off + 5] = sz;
    arr[off + 6] = r; arr[off + 7] = g; arr[off + 8] = b;
    arr[off + 9] = size;
    arr[off + 10] = phase; arr[off + 11] = twSpeed; arr[off + 12] = delay; arr[off + 13] = twAmp;
  }

  Yule.Geometry = Yule.Geometry || {};

  Yule.Geometry.buildTree = function (count, ornamentCount, rand) {
    var TREE_H = CONST.TREE_H;
    var TREE_R = CONST.TREE_R;
    var TREE_BASE_Y = CONST.TREE_BASE_Y;

    var tree = new Float32Array(count * STRIDES.tree);
    var ornaments = new Float32Array(ornamentCount * STRIDES.ornament);

    /* ---------- 枝干骨架 ---------- */
    var TIERS = 48;
    var branches = [];
    var totalW = 0;

    for (var i = 0; i < TIERS; i++) {
      var t = (i + 0.35) / TIERS;
      var y0 = 0.80 + t * TREE_SHELL_SPAN;
      var Rl = treeEnvelope(t);
      var nb = Math.max(4, Math.round((12.2 - 6.6 * t) * (0.86 + 0.28 * rand())));
      for (var b = 0; b < nb; b++) {
        var theta = (i * 2.399963229728653 + (b / nb) * TAU +
          (i % 2 ? 0.5 * TAU / nb : 0) + (rand() - 0.5) * 0.42) % TAU;
        var L = Rl * (0.78 + 0.34 * rand());
        if (rand() < 0.06) L *= 0.58;
        L = Math.max(L, 0.12);
        var up = L * (0.035 + 0.13 * rand());
        var droop = L * (0.20 + 0.12 * rand()) * (1 - 0.18 * t);
        var curl = (rand() - 0.5) * (0.20 + 0.45 * rand());
        var w = Math.pow(L + 0.16, 1.32);
        totalW += w;
        branches.push({
          theta: theta, ct: Math.cos(theta), st: Math.sin(theta),
          y0: y0, L: L, up: up, droop: droop, curl: curl, w: w, t: t
        });
      }
    }

    var garlandCount = Math.round(count * 0.026);
    var coreCount = Math.round(count * 0.022);
    var needleCount = count - garlandCount - coreCount;
    if (needleCount < 0) needleCount = 0;

    /* ---------- 针叶：按枝长权重分配 ---------- */
    var branchCounts = new Int32Array(branches.length);
    var acc = 0;
    var prev = 0;
    for (var bi = 0; bi < branches.length; bi++) {
      acc += needleCount * branches[bi].w / totalW;
      var target = Math.min(needleCount, Math.floor(acc + 1e-9));
      branchCounts[bi] = target - prev;
      prev = target;
    }
    if (branches.length) {
      branchCounts[branches.length - 1] += needleCount - prev;
    }

    var pidx = 0;
    var off = 0;

    function starDiskStart(rand) {
      var a = rand() * TAU;
      var rr = 2.05 + 4.85 * Math.pow(rand(), 0.72);
      return [Math.cos(a) * rr, (rand() - 0.5) * 0.22, Math.sin(a) * rr];
    }

    for (var bIdx = 0; bIdx < branches.length; bIdx++) {
      var br = branches[bIdx];
      var n = branchCounts[bIdx];
      var ct = br.ct;
      var st = br.st;
      var nt = -st; // 切向
      var tt = ct;
      for (var j = 0; j < n && pidx < count; j++, pidx++) {
        var s = Math.pow(rand(), 0.72);
        var lat = (rand() + rand() + rand() - 1.5) / 1.5; // 近三角分布 [-1, 1]
        var width = br.L * (0.085 + 0.13 * s);
        var spineR = s * br.L;
        var lateral = lat * width + br.curl * s * s * br.L;
        var px = ct * spineR + nt * lateral + (rand() - 0.5) * 0.028;
        var pz = st * spineR + tt * lateral + (rand() - 0.5) * 0.028;
        var py = br.y0 + br.up * s - br.droop * s * s -
          Math.abs(lat) * br.L * (0.02 + 0.065 * s) + (rand() - 0.5) * br.L * 0.028;
        if (py < 0.085) py = 0.085 + (0.085 - py) * 0.15;

        var tip = smoothstep(0.72, 0.98, s);
        var cr = rand();
        var r, g, bl, bright;
        if (cr < 0.50) {          // 翡翠青
          r = 0.08; g = 0.66; bl = 0.50;
          bright = 0.62 + 0.45 * rand() + tip * 0.38;
        } else if (cr < 0.72) {   // 冰蓝
          r = 0.32; g = 0.62; bl = 1.00;
          bright = 0.68 + 0.45 * rand() + tip * 0.36;
        } else if (cr < 0.87) {   // 暖金
          r = 1.00; g = 0.66; bl = 0.26;
          bright = 0.82 + 0.45 * rand() + tip * 0.30;
        } else if (cr < 0.93) {   // 星云玫瑰 / 紫
          r = 0.86; g = 0.30; bl = 0.62;
          bright = 0.70 + 0.40 * rand() + tip * 0.35;
        } else {                  // 枝梢亮闪
          r = 1.00; g = 0.95; bl = 0.82;
          bright = 1.05 + 0.65 * rand();
        }
        if (tip > 0.45 && rand() < 0.08 + tip * 0.20) {
          r = 1.00; g = 0.93; bl = 0.78;
          bright *= 1.25;
        }

        var size = (0.015 + Math.pow(rand(), 2.0) * 0.032) * (1 + 0.35 * tip);
        if (cr >= 0.93) size *= 1.15;

        var st0 = starDiskStart(rand);
        var delay = clamp((py / TREE_H) * 0.42 + rand() * 0.20, 0, 0.62);
        var o = pidx * STRIDES.tree;
        putTree(tree, o, px, py, pz,
          st0[0], st0[1], st0[2],
          r * bright, g * bright, bl * bright, size,
          rand() * TAU, 0.7 + rand() * 2.4, delay, 0.18 + rand() * 0.34);
        off = o + STRIDES.tree;
      }
    }

    /* ---------- 树芯：给树身一点通透的体积感 ---------- */
    for (var c = 0; c < coreCount && pidx < count; c++, pidx++) {
      var cy = 0.18 + Math.pow(rand(), 0.92) * 6.50;
      var cRl = envelopeAtY(cy);
      var crr = Math.pow(rand(), 0.55) * cRl * 0.86;
      var cth = rand() * TAU;
      var cpx = Math.cos(cth) * crr + (rand() - 0.5) * 0.06;
      var cpz = Math.sin(cth) * crr + (rand() - 0.5) * 0.06;
      var cpy = clamp(cy + (rand() - 0.5) * 0.08, 0.1, 6.8);
      var warmCore = rand() < 0.28;
      var cbright = 0.34 + rand() * 0.34;
      var c0 = starDiskStart(rand);
      var o2 = pidx * STRIDES.tree;
      var ccR, ccG, ccB;
      if (warmCore) { ccR = 0.70; ccG = 0.46; ccB = 0.20; }
      else { ccR = 0.08; ccG = 0.46; ccB = 0.40; }
      putTree(tree, o2, cpx, cpy, cpz,
        c0[0], c0[1], c0[2],
        ccR * cbright, ccG * cbright, ccB * cbright,
        0.011 + rand() * 0.019,
        rand() * TAU, 0.4 + rand() * 1.4,
        clamp((cpy / TREE_H) * 0.42 + rand() * 0.20, 0, 0.62),
        0.06 + rand() * 0.13);
      off = o2 + STRIDES.tree;
    }

    /* ---------- 三条螺旋灯带 ---------- */
    var gCounts = [
      Math.round(garlandCount * 0.34),
      Math.round(garlandCount * 0.33),
      0
    ];
    gCounts[2] = garlandCount - gCounts[0] - gCounts[1];

    for (var gk = 0; gk < 3; gk++) {
      var spec = GARLANDS[gk];
      var gc = gCounts[gk];
      for (var q = 0; q < gc && pidx < count; q++, pidx++) {
        var u = (q + rand()) / Math.max(gc, 1);
        var gy = 0.60 + u * 6.02 + (rand() - 0.5) * 0.05;
        var gRl = envelopeAtY(gy);
        var gang = spec.base + u * spec.turns * TAU + 0.09 * Math.sin(u * 19 + gk * 2.1);
        var grad = gRl * (1.0 + 0.045 * Math.sin(u * 27 + gk)) + (rand() - 0.5) * 0.045;
        var gpx = Math.cos(gang) * grad;
        var gpz = Math.sin(gang) * grad;
        var gpy = gy + (rand() - 0.5) * 0.04;
        if (gpy < 0.1) gpy = 0.1;

        var mixT = rand();
        var sparkle = rand() < 0.24 ? 1 : 0;
        var gr = lerp(spec.colA[0], spec.colB[0], sparkle ? 1 : mixT);
        var gg = lerp(spec.colA[1], spec.colB[1], sparkle ? 1 : mixT);
        var gb = lerp(spec.colA[2], spec.colB[2], sparkle ? 1 : mixT);
        var gbright = 1.0 + rand() * 0.55 + (sparkle ? 0.35 : 0) + (rand() < 0.06 ? 0.5 : 0);
        var gsize = (0.018 + Math.pow(rand(), 2) * 0.030) * spec.sizeMul;
        if (rand() < 0.055) gsize *= 1.55;

        var g0 = starDiskStart(rand);
        var go = pidx * STRIDES.tree;
        putTree(tree, go, gpx, gpy, gpz,
          g0[0], g0[1], g0[2],
          gr * gbright, gg * gbright, gb * gbright, gsize,
          rand() * TAU, 0.9 + rand() * 2.2,
          clamp((gpy / TREE_H) * 0.42 + rand() * 0.20, 0, 0.62),
          0.16 + rand() * 0.30);
        off = go + STRIDES.tree;
      }
    }

    /* 若预算有微小误差，用树芯粒子补齐，保证顶点数与缓冲区严格一致。 */
    while (pidx < count) {
      var fy = 0.2 + rand() * 6.4;
      var fa = rand() * TAU;
      var fr = Math.pow(rand(), 0.55) * envelopeAtY(fy) * 0.8;
      var fs0 = starDiskStart(rand);
      putTree(tree, pidx * STRIDES.tree,
        Math.cos(fa) * fr, fy, Math.sin(fa) * fr,
        fs0[0], fs0[1], fs0[2],
        0.05, 0.22, 0.18, 0.012,
        rand() * TAU, 1.0, 0.25, 0.08);
      pidx++;
    }

    /* ---------- 星形挂饰：六成沿灯带，四成缀在枝梢 ---------- */
    for (var oi = 0; oi < ornamentCount; oi++) {
      var ox, oy, oz, osize, palIdx, col;
      var onGarland = rand() < 0.60;
      if (onGarland) {
        var gs = GARLANDS[Math.floor(rand() * 3)];
        var gu = 0.02 + rand() * 0.96;
        oy = 0.60 + gu * 6.02 + (rand() - 0.5) * 0.05;
        var oRl = envelopeAtY(oy);
        var oang = gs.base + gu * gs.turns * TAU + 0.09 * Math.sin(gu * 19 + 1.3);
        var orad = oRl * 1.035 + (rand() - 0.5) * 0.03;
        ox = Math.cos(oang) * orad;
        oz = Math.sin(oang) * orad;
        osize = 0.048 + Math.pow(rand(), 0.85) * 0.050;
        palIdx = rand() < 0.32 ? Math.floor(rand() * ORNAMENT_COLORS.length) : (rand() < 0.45 ? [0, 1, 2][GARLANDS.indexOf(gs)] : 3);
      } else {
        var obr = branches[Math.floor(rand() * branches.length)];
        var os = rand() < 0.72 ? (0.93 + rand() * 0.10) : (0.70 + rand() * 0.22);
        var orad2 = obr.L * os;
        var olat = (rand() - 0.5) * 0.10;
        ox = obr.ct * orad2 - obr.st * olat;
        oz = obr.st * orad2 + obr.ct * olat;
        oy = obr.y0 + obr.up * os - obr.droop * os * os - 0.025 - rand() * 0.03;
        osize = 0.060 + Math.pow(rand(), 0.9) * 0.065;
        palIdx = Math.floor(rand() * ORNAMENT_COLORS.length);
      }
      oy = clamp(oy, 0.35, 6.75);
      col = ORNAMENT_COLORS[palIdx % ORNAMENT_COLORS.length];
      var kind = rand() < 0.42 ? 1 : 0;
      var obright = 1.20 + rand() * 0.60;
      if (kind) { osize *= 1.15; obright *= 1.10; }
      var oo = oi * STRIDES.ornament;
      ornaments[oo] = ox; ornaments[oo + 1] = oy; ornaments[oo + 2] = oz;
      ornaments[oo + 3] = col[0] * obright;
      ornaments[oo + 4] = col[1] * obright;
      ornaments[oo + 5] = col[2] * obright;
      ornaments[oo + 6] = osize;
      ornaments[oo + 7] = rand() * TAU;
      ornaments[oo + 8] = (rand() < 0.5 ? -1 : 1) * (0.28 + rand() * 0.75);
      ornaments[oo + 9] = 0.20 + rand() * 0.34;
      ornaments[oo + 10] = kind;
    }

    return {
      tree: tree,
      treeCount: count,
      ornament: ornaments,
      ornamentCount: ornamentCount
    };
  };

  /* ------------------------------------------------------------------ */
  /* 旋涡星系                                                            */
  /* ------------------------------------------------------------------ */

  var ARM_COLORS = [
    [1.00, 0.70, 0.34],
    [0.42, 0.68, 1.00],
    [0.92, 0.42, 0.70],
    [0.30, 0.82, 0.74]
  ];

  Yule.Geometry.buildGalaxy = function (count, rand) {
    var data = new Float32Array(count * STRIDES.point);
    var HALF_PI = Math.PI / 2;

    for (var i = 0; i < count; i++) {
      var x, y, z, r, g, b, size, bright;
      var isArm = rand() < 0.78;
      if (isArm) {
        var arm = Math.floor(rand() * 4);
        var rr = 1.9 + 5.1 * Math.pow(rand(), 0.66);
        var th = arm * HALF_PI + 2.32 * Math.log(rr / 2.0) + gauss(rand) * 0.18;
        x = Math.cos(th) * rr + gauss(rand) * 0.07;
        z = Math.sin(th) * rr + gauss(rand) * 0.07;
        y = 0.025 + gauss(rand) * 0.040;
        var base = ARM_COLORS[arm];
        var toWhite = rand() < 0.22 ? (0.25 + rand() * 0.30) : 0;
        r = base[0]; g = base[1]; b = base[2];
        if (toWhite > 0) {
          r = lerp(r, 0.92, toWhite);
          g = lerp(g, 0.94, toWhite);
          b = lerp(b, 1.00, toWhite);
        }
        bright = (0.68 + 0.60 * rand()) * (1.0 - 0.40 * smoothstep(3.2, 7.4, rr));
        var warm = smoothstep(3.4, 1.8, rr) * 0.38;
        r = lerp(r, 1.00, warm);
        g = lerp(g, 0.78, warm);
        b = lerp(b, 0.44, warm);
        size = 0.0085 + Math.pow(rand(), 2.2) * 0.017;
        if (rand() < 0.026) size += 0.013;
      } else {
        var dr = 1.75 + 5.35 * Math.pow(rand(), 0.58);
        var dth = rand() * TAU;
        x = Math.cos(dth) * dr + gauss(rand) * 0.20;
        z = Math.sin(dth) * dr + gauss(rand) * 0.20;
        var inner = smoothstep(3.9, 1.9, dr);
        y = 0.015 + gauss(rand) * 0.045 + inner * 0.02;
        r = lerp(0.34, 1.00, inner * 0.72);
        g = lerp(0.52, 0.74, inner * 0.72);
        b = lerp(1.00, 0.42, inner * 0.72);
        if (rand() < 0.16) {
          r = lerp(r, 0.78, 0.5);
          g = lerp(g, 0.44, 0.5);
          b = lerp(b, 0.90, 0.5);
        }
        bright = 0.24 + 0.36 * rand();
        size = 0.009 + Math.pow(rand(), 2.2) * 0.014;
        if (rand() < 0.015) size += 0.011;
      }
      if (y < 0.002) y = 0.002 + rand() * 0.02;

      var o = i * STRIDES.point;
      data[o] = x; data[o + 1] = y; data[o + 2] = z;
      data[o + 3] = r * bright; data[o + 4] = g * bright; data[o + 5] = b * bright;
      data[o + 6] = size;
      data[o + 7] = rand() * TAU;        // phase
      data[o + 8] = 0.5 + rand() * 2.0;  // twinkle speed
      data[o + 9] = 0.15 + rand() * 0.35; // twinkle amp
      data[o + 10] = rand();             // seed
    }

    return { data: data, count: count };
  };

  /* ------------------------------------------------------------------ */
  /* 环形星轨                                                            */
  /* ------------------------------------------------------------------ */

  var RING_SPECS = [
    { r: 4.10, y: 2.30, tiltX: 0.20, tiltZ: -0.15, yaw0: 0.35, yawSpeed: 0.052, color: [0.42, 0.72, 1.00], share: 0.30 },
    { r: 3.28, y: 4.45, tiltX: -0.25, tiltZ: 0.21, yaw0: 1.85, yawSpeed: -0.040, color: [1.00, 0.76, 0.42], share: 0.28 },
    { r: 2.34, y: 6.05, tiltX: 0.33, tiltZ: 0.13, yaw0: 4.10, yawSpeed: 0.058, color: [0.52, 0.80, 1.00], share: 0.20 },
    { r: 6.85, y: 3.55, tiltX: 0.40, tiltZ: -0.22, yaw0: 3.20, yawSpeed: 0.018, color: [0.80, 0.64, 1.00], share: 0.22, lineMul: 0.42, pointMul: 0.82 }
  ];

  function tiltPoint(x, y, z, tx, tz, out) {
    var cx = Math.cos(tx), sx = Math.sin(tx);
    var cz = Math.cos(tz), sz = Math.sin(tz);
    var y1 = y * cx - z * sx;
    var z1 = y * sx + z * cx;
    out[0] = x * cz - y1 * sz;
    out[1] = x * sz + y1 * cz;
    out[2] = z1;
  }

  Yule.Geometry.buildRings = function (pointCount, rand) {
    var points = new Float32Array(pointCount * STRIDES.point);
    var LINE_SEGMENTS = 180;
    var LINE_VERTS = LINE_SEGMENTS + 1;
    var lines = new Float32Array(RING_SPECS.length * LINE_VERTS * STRIDES.ringLine);
    var tmp = [0, 0, 0];

    var counts = [
      Math.round(pointCount * RING_SPECS[0].share),
      Math.round(pointCount * RING_SPECS[1].share),
      Math.round(pointCount * RING_SPECS[2].share),
      0
    ];
    counts[3] = pointCount - counts[0] - counts[1] - counts[2];

    var pidx = 0;
    for (var k = 0; k < RING_SPECS.length; k++) {
      var spec = RING_SPECS[k];
      for (var n = 0; n < counts[k] && pidx < pointCount; n++, pidx++) {
        var th = rand() * TAU;
        var rr = spec.r + gauss(rand) * 0.045;
        tiltPoint(Math.cos(th) * rr, gauss(rand) * 0.028, Math.sin(th) * rr,
          spec.tiltX, spec.tiltZ, tmp);
        var bright = (0.85 + rand() * 0.7) * (spec.pointMul || 1.0);
        var whiteMix = rand() < 0.12 ? 0.55 : 0;
        var r = lerp(spec.color[0], 0.95, whiteMix) * bright;
        var g = lerp(spec.color[1], 0.97, whiteMix) * bright;
        var b = lerp(spec.color[2], 1.00, whiteMix) * bright;
        var size = 0.012 + Math.pow(rand(), 2) * 0.024;
        if (rand() < 0.05) size += 0.022;

        var o = pidx * STRIDES.point;
        points[o] = tmp[0]; points[o + 1] = tmp[1] + spec.y; points[o + 2] = tmp[2];
        points[o + 3] = r; points[o + 4] = g; points[o + 5] = b;
        points[o + 6] = size;
        points[o + 7] = rand() * TAU;
        points[o + 8] = 0.8 + rand() * 2.2;
        points[o + 9] = spec.yaw0;
        points[o + 10] = spec.yawSpeed;
      }

      var lb = k * LINE_VERTS * STRIDES.ringLine;
      for (var s = 0; s <= LINE_SEGMENTS; s++) {
        var lth = (s / LINE_SEGMENTS) * TAU;
        tiltPoint(Math.cos(lth) * spec.r, 0, Math.sin(lth) * spec.r,
          spec.tiltX, spec.tiltZ, tmp);
        var lo = lb + s * STRIDES.ringLine;
        lines[lo] = tmp[0]; lines[lo + 1] = tmp[1] + spec.y; lines[lo + 2] = tmp[2];
        var lineMul = 0.34 * (spec.lineMul || 1.0);
        lines[lo + 3] = spec.color[0] * lineMul;
        lines[lo + 4] = spec.color[1] * lineMul;
        lines[lo + 5] = spec.color[2] * lineMul;
        lines[lo + 6] = spec.yaw0;
        lines[lo + 7] = spec.yawSpeed;
      }
    }

    return {
      points: points,
      pointCount: pointCount,
      lines: lines,
      lineCount: lines.length / STRIDES.ringLine,
      lineRanges: RING_SPECS.map(function (_, k) {
        return { start: k * LINE_VERTS, count: LINE_VERTS };
      })
    };
  };

  /* ------------------------------------------------------------------ */
  /* 背景恒星与亮星                                                      */
  /* ------------------------------------------------------------------ */

  function pickStarColor(rand) {
    var p = rand();
    if (p < 0.34) return [1.00, 0.93, 0.82]; // 暖白
    if (p < 0.58) return [0.72, 0.84, 1.00]; // 冰蓝
    if (p < 0.78) return [0.95, 0.97, 1.00]; // 纯白
    if (p < 0.92) return [1.00, 0.78, 0.48]; // 金色
    return [1.00, 0.62, 0.76];               // 玫红
  }

  function skyPosition(rand, bandBias) {
    var az = rand() * TAU;
    var el;
    if (rand() < bandBias) {
      // 一条倾斜的银河带，亮星也沿带聚集
      el = gauss(rand) * 0.19 + 0.10 * Math.sin(az * 2 + 0.8);
    } else {
      el = Math.asin(-0.85 + 1.70 * rand());
    }
    var rad = 42 + rand() * 38;
    var ce = Math.cos(el);
    var x = ce * Math.cos(az) * rad;
    var y = Math.sin(el) * rad;
    var z = ce * Math.sin(az) * rad;

    // 让银河带略微倾斜穿过视野
    var bAng = 0.82;
    var cb = Math.cos(bAng), sb = Math.sin(bAng);
    var y2 = y * cb - z * sb;
    var z2 = y * sb + z * cb;
    return [x, y2, z2];
  }

  Yule.Geometry.buildStars = function (count, heroCount, rand) {
    var stars = new Float32Array(count * STRIDES.point);
    var heroes = new Float32Array(heroCount * STRIDES.point);

    for (var i = 0; i < count; i++) {
      var pos = skyPosition(rand, 0.58);
      var col = pickStarColor(rand);
      var bright = 0.32 + Math.pow(rand(), 2.6) * 1.70;
      var size = 0.022 + Math.pow(rand(), 2.5) * 0.065;
      if (rand() < 0.03) size += 0.03;
      var o = i * STRIDES.point;
      stars[o] = pos[0]; stars[o + 1] = pos[1]; stars[o + 2] = pos[2];
      stars[o + 3] = col[0] * bright; stars[o + 4] = col[1] * bright; stars[o + 5] = col[2] * bright;
      stars[o + 6] = size;
      stars[o + 7] = rand() * TAU;
      stars[o + 8] = 0.4 + rand() * 2.6;
      stars[o + 9] = 0.12 + rand() * 0.38;
      stars[o + 10] = 0;
    }

    for (var h = 0; h < heroCount; h++) {
      var hp = skyPosition(rand, 0.62);
      var hc = pickStarColor(rand);
      var hb = 0.95 + rand() * 0.70;
      var hs = 0.28 + Math.pow(rand(), 2.0) * 0.62;
      if (rand() < 0.12) hs *= 1.3;
      var kind = rand() < 0.55 ? 1 : 0;
      var ho = h * STRIDES.point;
      heroes[ho] = hp[0]; heroes[ho + 1] = hp[1]; heroes[ho + 2] = hp[2];
      heroes[ho + 3] = hc[0] * hb; heroes[ho + 4] = hc[1] * hb; heroes[ho + 5] = hc[2] * hb;
      heroes[ho + 6] = hs;
      heroes[ho + 7] = rand() * TAU;                              // spin phase
      heroes[ho + 8] = (rand() < 0.5 ? -1 : 1) * (0.12 + rand() * 0.35); // spin speed
      heroes[ho + 9] = kind;
      heroes[ho + 10] = rand() * TAU;                             // twinkle phase
    }

    return { stars: stars, starCount: count, heroes: heroes, heroCount: heroCount };
  };

  /* ------------------------------------------------------------------ */
  /* 漂浮星尘                                                            */
  /* ------------------------------------------------------------------ */

  Yule.Geometry.buildDust = function (count, rand) {
    var data = new Float32Array(count * STRIDES.point);
    for (var i = 0; i < count; i++) {
      var ang = rand() * TAU;
      var rr = 2.4 + Math.pow(rand(), 0.75) * 6.2;
      var x = Math.cos(ang) * rr + gauss(rand) * 0.30;
      var z = Math.sin(ang) * rr + gauss(rand) * 0.30;
      var y = rand() * 13.5;

      var cp = rand();
      var r, g, b;
      if (cp < 0.55) { r = 0.62; g = 0.80; b = 1.00; }
      else if (cp < 0.82) { r = 1.00; g = 0.78; b = 0.45; }
      else { r = 0.35; g = 0.90; b = 0.75; }
      var bright = 0.34 + rand() * 0.42;
      var size = 0.009 + Math.pow(rand(), 2) * 0.018;
      if (rand() < 0.04) size += 0.018;

      var o = i * STRIDES.point;
      data[o] = x; data[o + 1] = y; data[o + 2] = z;
      data[o + 3] = r * bright; data[o + 4] = g * bright; data[o + 5] = b * bright;
      data[o + 6] = size;
      data[o + 7] = rand() * TAU;        // phase
      data[o + 8] = 0.35 + rand() * 1.10; // fall speed
      data[o + 9] = rand();             // seed
      data[o + 10] = 0.20 + rand() * 0.35; // twinkle amp
    }
    return { data: data, count: count };
  };

  /* ------------------------------------------------------------------ */
  /* 许愿粒子                                                            */
  /* ------------------------------------------------------------------ */

  Yule.Geometry.buildWish = function (count, rand) {
    var data = new Float32Array(count * STRIDES.wish);
    for (var i = 0; i < count; i++) {
      var cp = rand();
      var r, g, b, bright, size;
      if (cp < 0.56) {          // 香槟金
        r = 1.00; g = 0.74; b = 0.34; bright = 0.90 + rand() * 0.50;
      } else if (cp < 0.80) {   // 月白
        r = 1.00; g = 0.96; b = 0.88; bright = 1.00 + rand() * 0.45;
      } else if (cp < 0.94) {   // 冰蓝
        r = 0.55; g = 0.82; b = 1.00; bright = 0.85 + rand() * 0.45;
      } else {                  // 翡翠
        r = 0.35; g = 0.95; b = 0.75; bright = 0.80 + rand() * 0.40;
      }
      size = 0.024 + Math.pow(rand(), 1.7) * 0.048;
      if (cp < 0.56 && rand() < 0.15) size *= 1.14;

      var o = i * STRIDES.wish;
      data[o] = rand();        // 出发错峰
      data[o + 1] = rand() * TAU; // 初始角度
      data[o + 2] = rand();    // 旋转圈数随机
      data[o + 3] = rand();    // 半径 / 爆散方向随机
      data[o + 4] = r * bright;
      data[o + 5] = g * bright;
      data[o + 6] = b * bright;
      data[o + 7] = size;
    }
    return { data: data, count: count };
  };

  /* ------------------------------------------------------------------ */
  /* 树底辉光盘                                                          */
  /* ------------------------------------------------------------------ */

  Yule.Geometry.buildBaseGlow = function (count, rand) {
    var data = new Float32Array(count * STRIDES.point);
    for (var i = 0; i < count; i++) {
      var ang = rand() * TAU;
      var rr = 0.8 + Math.pow(rand(), 0.70) * 6.4;
      var x = Math.cos(ang) * rr + gauss(rand) * 0.12;
      var z = Math.sin(ang) * rr + gauss(rand) * 0.12;
      var y = 0.025 + rand() * 0.05;

      var inner = smoothstep(5.2, 1.9, rr);
      var r = lerp(0.32, 1.00, inner);
      var g = lerp(0.50, 0.72, inner);
      var b = lerp(0.95, 0.38, inner);
      if (rand() < 0.22) {
        r = lerp(r, 0.84, 0.45);
        g = lerp(g, 0.42, 0.45);
        b = lerp(b, 0.86, 0.45);
      }
      var bright = 0.26 + rand() * 0.34;
      var size = 0.022 + Math.pow(rand(), 2) * 0.12;
      if (rand() < 0.04) size += 0.10;

      var o = i * STRIDES.point;
      data[o] = x; data[o + 1] = y; data[o + 2] = z;
      data[o + 3] = r * bright; data[o + 4] = g * bright; data[o + 5] = b * bright;
      data[o + 6] = size;
      data[o + 7] = rand() * TAU;
      data[o + 8] = 0.4 + rand() * 1.4;
      data[o + 9] = 0.10 + rand() * 0.25;
      data[o + 10] = rr / 7.2;
    }
    return { data: data, count: count };
  };
})();
