/*!
 * life-bg.js —— 背景：康威生命游戏 (Conway's Game of Life)
 *
 * 行为：
 *   1. 首次打开时随机初始化；同一标签页内换页、刷新都会接着上一盘演化；
 *   2. 之后以固定节奏（约 16 代/秒）在环形网格上演化：纯白底 + #e9eddf 像素点，
 *      只有这两个颜色；网格按屏幕分辨率自适应，桌面端约 320×180 个像素点；
 *   3. 规则 = 标准 B3/S23 + 两条「防结壳」的补充（见 MAX_AGE）：
 *      a) 局部冻结清除：某个位置的 3×3 邻域连续 MAX_AGE 代没有变化（静物就是这样），
 *         这一格就死。同一块静物的所有细胞的冻结计时是同一代开始的，所以会**整块同时消失**，
 *         不会像「按细胞寿命逐个死」那样被邻居又生回来（那样只会闪一下、方块还在）；
 *      b) 抖动老化：邻域一直在变（振荡子核心细胞每代都被"刷新"）但细胞本身连续存活
 *         超过 MAX_AGE 代，也让它死，免得原地抽搐个没完。
 *      滑翔机、随机汤这类细胞寿命只有 1~3 代、邻域一直在变的动态结构不受影响；
 *   4. 活细胞数量有下限（MIN_POP）：掉下去就随机补种，同时变化率过低也补，
 *      所以画面会一直维持在一个"乱 → 衰 → 补新乱"的循环里，不会越跑越冷清；
 *   5. 背景开关记在 localStorage，当前棋盘记在 sessionStorage 里。
 *
 * 把 MAX_AGE 设成 0 就退回纯正的 B3/S23（MIN_POP 也可以设 0 关掉补种）。
 *
 * 无第三方依赖；在文件末尾暴露 window.__catrixLife 方便调试。
 */
(function (global) {
  'use strict';

  var doc = global.document;
  if (!doc) { return; }

  var canvas = doc.getElementById('life-canvas');
  if (!canvas || !canvas.getContext) { return; }
  var ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) { return; }

  var toggle = doc.getElementById('bg-toggle');
  var ROOT = doc.documentElement;
  var STORAGE_KEY = 'catrix-bg';
  var STATE_KEY = 'catrix-life-state';
  var MODE_LIFE = 'life';
  var MODE_WHITE = 'white';

  /* ------------------------------------------------------------------ *
   * 读取后台配置（来自 js/life-config.js 或全局 LIFE_CONFIG）
   * ------------------------------------------------------------------ */
  var cfg = (global.LIFE_CONFIG && typeof global.LIFE_CONFIG === 'object') ? global.LIFE_CONFIG : {};

  var LITTLE_ENDIAN = (function () {
    var buf = new ArrayBuffer(4);
    new Uint32Array(buf)[0] = 1;
    return new Uint8Array(buf)[0] === 1;
  })();

  function parseHexToUint32(colorStr, fallbackHex) {
    if (!colorStr || typeof colorStr !== 'string') {
      colorStr = fallbackHex;
    }
    var c = colorStr.trim().replace(/^#/, '');
    var r = 0, g = 0, b = 0, a = 255;
    if (c.length === 3) {
      r = parseInt(c.charAt(0) + c.charAt(0), 16);
      g = parseInt(c.charAt(1) + c.charAt(1), 16);
      b = parseInt(c.charAt(2) + c.charAt(2), 16);
    } else if (c.length === 4) {
      r = parseInt(c.charAt(0) + c.charAt(0), 16);
      g = parseInt(c.charAt(1) + c.charAt(1), 16);
      b = parseInt(c.charAt(2) + c.charAt(2), 16);
      a = parseInt(c.charAt(3) + c.charAt(3), 16);
    } else if (c.length === 6) {
      r = parseInt(c.slice(0, 2), 16);
      g = parseInt(c.slice(2, 4), 16);
      b = parseInt(c.slice(4, 6), 16);
    } else if (c.length === 8) {
      r = parseInt(c.slice(0, 2), 16);
      g = parseInt(c.slice(2, 4), 16);
      b = parseInt(c.slice(4, 6), 16);
      a = parseInt(c.slice(6, 8), 16);
    } else {
      var fb = fallbackHex.trim().replace(/^#/, '');
      r = parseInt(fb.slice(0, 2), 16);
      g = parseInt(fb.slice(2, 4), 16);
      b = parseInt(fb.slice(4, 6), 16);
    }
    if (isNaN(r) || isNaN(g) || isNaN(b) || isNaN(a)) {
      r = 0; g = 0; b = 0; a = 255;
    }
    if (LITTLE_ENDIAN) {
      return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
    } else {
      return ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
    }
  }

  var CELL_COLOR_STR = cfg.cellColor || '#e9eddf';
  var BG_COLOR_STR = cfg.bgColor || '#ffffff';
  var PX_BG = parseHexToUint32(BG_COLOR_STR, '#ffffff');
  var PX_CELL = parseHexToUint32(CELL_COLOR_STR, '#e9eddf');

  function updateColors() {
    var dark = ROOT.getAttribute('data-theme') === 'dark';
    var style = global.getComputedStyle(ROOT);
    BG_COLOR_STR = dark ? style.getPropertyValue('--color-bg').trim() : (cfg.bgColor || '#ffffff');
    CELL_COLOR_STR = dark ? style.getPropertyValue('--life-cell-color').trim() : (cfg.cellColor || '#e9eddf');
    PX_BG = parseHexToUint32(BG_COLOR_STR, '#ffffff');
    PX_CELL = parseHexToUint32(CELL_COLOR_STR, '#e9eddf');
    canvas.style.backgroundColor = BG_COLOR_STR;
    ctx.fillStyle = BG_COLOR_STR;
    ctx.fillRect(0, 0, viewW, viewH);
    if (cur) { render(); }
    if (global.__catrixLife) {
      global.__catrixLife.colors = { dead: BG_COLOR_STR, alive: CELL_COLOR_STR };
    }
  }

  var off = null;          // 网格分辨率的离屏画布
  var offCtx = null;
  var imgData = null;
  var pixels = null;       // imgData 的 32 位视图

  /* ------------------------------------------------------------------ *
   * 预设图案：'O' 表示活细胞。weight 越大越容易被随机选中；
   * copies 是整屏大约播几份（最终会乘一个随机系数，位置/朝向全部随机，
   * 不做等距排布，免得看起来像壁纸）。
   * ------------------------------------------------------------------ */
  var PATTERNS = [
    {
      name: 'gosper-glider-gun',
      weight: 3,
      copies: 5,
      ascii: [
        '........................O...........',
        '......................O.O...........',
        '............OO......OO............OO',
        '...........O...O....OO............OO',
        'OO........O.....O...OO..............',
        'OO........O...O.OO....O.O...........',
        '..........O.....O.......O...........',
        '...........O...O....................',
        '............OO......................'
      ]
    },
    {
      name: 'pi-heptomino',
      weight: 3,
      copies: 22,
      ascii: [
        'OOO',
        'O.O',
        'O.O'
      ]
    },
    {
      name: 'acorn',
      weight: 4,
      copies: 20,
      ascii: [
        '.O.....',
        '...O...',
        'OO..OOO'
      ]
    },
    {
      name: 'r-pentomino',
      weight: 4,
      copies: 24,
      ascii: [
        '.OO',
        'OO.',
        '.O.'
      ]
    },
    {
      name: 'diehard',
      weight: 1,
      copies: 20,
      ascii: [
        '......O.',
        'OO......',
        '.O...OOO'
      ]
    },
    { name: 'random-soup', kind: 'soup', weight: 4, density: 0.18 },
    { name: 'mirror-soup', kind: 'mirror-soup', weight: 2, density: 0.24 },
    { name: 'glider-swarm', kind: 'gliders', weight: 3 },
    { name: 'methuselah-mix', kind: 'mix', weight: 4 }
  ];

  /* 长寿种子库：混搭播撒用（都是经过验证的小图案，会各自炸开成一片混乱） */
  var MIX = ['pi-heptomino', 'r-pentomino', 'acorn', 'diehard'];

  /* 滑翔机的四个朝向 */
  var GLIDERS = {
    dr: ['.O.', '..O', 'OOO'],
    dl: ['.O.', 'O..', 'OOO'],
    ur: ['OOO', '..O', '.O.'],
    ul: ['OOO', 'O..', '.O.']
  };

  /* ------------------------------------------------------------------ *
   * 网格状态与配置
   * ------------------------------------------------------------------ */
  var MAX_AGE = typeof cfg.maxAge === 'number' ? Math.max(0, cfg.maxAge | 0) : 0; // 0 = 纯正 B3/S23（默认）
  var MIN_POP = typeof cfg.minPop === 'number' ? Math.max(0, cfg.minPop) : 0.03;
  var AUTO_REPLENISH = Boolean(cfg.autoReplenish);                                // 默认 false：页面未刷新情况下只持续进行现有生命游戏
  var hasCustomStepMs = typeof cfg.stepMs === 'number' && cfg.stepMs > 0;
  var STEP_MS = hasCustomStepMs ? cfg.stepMs : 60;                                // 每代间隔毫秒数
  var cell = 6, cols = 0, rows = 0, viewW = 0, viewH = 0;
  var cur = null, buf = null, age = null, frozen = null, prevSig = null;
  var pop = 0, changed = 0, still = 0, stirs = 0, reseeds = 0, injects = 0;
  var running = false, rafId = 0, lastStep = 0, lastPick = null;
  var resizeTimer = 0;

  /* ------------------------------------------------------------------ *
   * 工具
   * ------------------------------------------------------------------ */
  /* 让不同分辨率下屏幕上大约都有 5~6 万个像素点：
     1920×1080 → cell 6（320×180），4K → cell 12（320×180），手机 → cell 3。
     也可在配置文件中设置 cellSize 固定方块大小。 */
  function computeCellSize(w, h) {
    if (typeof cfg.cellSize === 'number' && cfg.cellSize > 0) {
      return Math.round(cfg.cellSize);
    }
    var s = Math.round(Math.sqrt(w * h) / 245);
    if (s < 3) { s = 3; }
    if (s > 14) { s = 14; }
    return s;
  }

  function readMode() {
    try {
      var v = global.localStorage && global.localStorage.getItem(STORAGE_KEY);
      return v === MODE_WHITE ? MODE_WHITE : MODE_LIFE;
    } catch (e) {
      return MODE_LIFE;
    }
  }

  function saveMode(mode) {
    try {
      if (global.localStorage) { global.localStorage.setItem(STORAGE_KEY, mode); }
    } catch (e) { /* 隐私模式下忽略 */ }
  }

  /* 同一标签页共享棋盘；保存老化信息，让下一代的演化也保持一致。 */
  function snapshotState() {
    if (!cur) { return null; }
    return {
      version: 1, cols: cols, rows: rows,
      cells: Array.prototype.slice.call(cur),
      ages: Array.prototype.slice.call(age),
      frozen: Array.prototype.slice.call(frozen),
      signatures: Array.prototype.slice.call(prevSig),
      still: still,
      preset: ROOT.getAttribute('data-life-preset')
    };
  }

  function saveState() {
    if (!cur) { return; }
    try {
      global.sessionStorage.setItem(STATE_KEY, JSON.stringify(snapshotState()));
    } catch (e) { /* 存储不可用时，动画仍可运行。 */ }
  }

  function readState() {
    try {
      var state = JSON.parse(global.sessionStorage.getItem(STATE_KEY));
      if (!state || state.version !== 1 || state.cols <= 0 || state.rows <= 0 ||
          (state.cols | 0) !== state.cols || (state.rows | 0) !== state.rows) { return null; }
      var valid = ['cells', 'ages', 'frozen', 'signatures'].every(function (key) {
        return Array.isArray(state[key]) && state[key].length === state.cols * state.rows;
      });
      return valid ? state : null;
    } catch (e) { return null; }
  }

  function parsePattern(p) {
    if (p._cells) { return p; }
    var cells = [], w = 0, h = p.ascii.length;
    for (var y = 0; y < h; y++) {
      var row = p.ascii[y];
      if (row.length > w) { w = row.length; }
      for (var x = 0; x < row.length; x++) {
        if (row.charAt(x) === 'O') { cells.push([x, y]); }
      }
    }
    p._cells = cells;
    p.w = w;
    p.h = h;
    return p;
  }

  function pickPattern() {
    var total = 0, i, p;
    for (i = 0; i < PATTERNS.length; i++) { total += PATTERNS[i].weight || 1; }
    for (var attempt = 0; attempt < 2; attempt++) {
      var r = Math.random() * total;
      for (i = 0; i < PATTERNS.length; i++) {
        r -= (PATTERNS[i].weight || 1);
        if (r <= 0) { p = PATTERNS[i]; break; }
      }
      if (p && (p !== lastPick || PATTERNS.length < 2)) { break; }
      p = null;
    }
    if (!p) {
      p = PATTERNS[Math.floor(Math.random() * PATTERNS.length)];
    }
    lastPick = p;
    return p;
  }

  /* ------------------------------------------------------------------ *
   * 播种区域
   * 默认 AVOID_CONTENT = false：底纹很淡，整屏都铺（只让出顶部吸顶导航那一条）。
   * 若把 AVOID_CONTENT 设成 true，则初始只播在左右两条留白带里，避开 1020px 宽的正文列。
   * ------------------------------------------------------------------ */
  var CONTENT_W = 1020;      // 与主题 --container-width 一致
  var SAFE_TOP_PX = 76;      // 吸顶导航 64px + 余量
  var MIN_BAND = 6;          // 一侧留白少于 6 格就不再避让
  var AVOID_CONTENT = false; // 底纹很淡，不需要避开正文列：整屏铺（设 true 可恢复避让）

  function bands() {
    var top = Math.max(0, Math.min(rows, Math.round(SAFE_TOP_PX / cell)));
    if (!AVOID_CONTENT) { return [{ x0: 0, x1: cols, y0: top, y1: rows }]; }
    var left = Math.max(0, Math.min(cols, Math.round((viewW - CONTENT_W) / 2 / cell)));
    var right = Math.max(0, Math.min(cols, cols - Math.round((viewW + CONTENT_W) / 2 / cell)));
    if (left < MIN_BAND || right < MIN_BAND) {
      return [{ x0: 0, x1: cols, y0: top, y1: rows }];
    }
    return [
      { x0: 0, x1: left, y0: top, y1: rows },
      { x0: cols - right, x1: cols, y0: top, y1: rows }
    ];
  }

  /* 在留白带里按面积加权随机取一个左上角，保证 w×h 整个落在带内 */
  function pickSpot(zones, w, h) {
    var list = [], total = 0, i, b, aw, ah;
    for (i = 0; i < zones.length; i++) {
      b = zones[i];
      aw = b.x1 - b.x0 - w + 1;
      ah = b.y1 - b.y0 - h + 1;
      if (aw > 0 && ah > 0) { list.push({ b: b, aw: aw, ah: ah }); total += aw * ah; }
    }
    if (!list.length) { return null; }
    var r = Math.random() * total;
    for (i = 0; i < list.length; i++) {
      r -= list[i].aw * list[i].ah;
      if (r <= 0 || i === list.length - 1) {
        var z = list[i];
        return {
          x: z.b.x0 + Math.floor(Math.random() * z.aw),
          y: z.b.y0 + Math.floor(Math.random() * z.ah)
        };
      }
    }
    return null;
  }

  /* 两个矩形（含间距 gap）是否相交 */
  function overlaps(placed, x, y, w, h, gap) {
    for (var i = 0; i < placed.length; i++) {
      var r = placed[i];
      if (x - gap < r.x + r.w && r.x - gap < x + w &&
          y - gap < r.y + r.h && r.y - gap < y + h) {
        return true;
      }
    }
    return false;
  }

  function patternSize(p, rot) {
    parsePattern(p);
    return (rot % 2 === 0) ? { w: p.w, h: p.h } : { w: p.h, h: p.w };
  }

  /* ------------------------------------------------------------------ *
   * 播种
   * ------------------------------------------------------------------ */
  function putGlider(ox, oy, dir) {
    var shape = GLIDERS[dir] || GLIDERS.dr;
    for (var y = 0; y < shape.length; y++) {
      for (var x = 0; x < shape[y].length; x++) {
        if (shape[y].charAt(x) !== 'O') { continue; }
        var gx = (ox + x) % cols; if (gx < 0) { gx += cols; }
        var gy = (oy + y) % rows; if (gy < 0) { gy += rows; }
        cur[gy * cols + gx] = 1;
      }
    }
  }

  /* rot：顺时针 90° 的倍数；flip：左右镜像。合起来 8 种朝向 */
  function drawPattern(p, ox, oy, rot, flip) {
    parsePattern(p);
    var w = p.w, h = p.h;
    for (var i = 0; i < p._cells.length; i++) {
      var cx = p._cells[i][0], cy = p._cells[i][1];
      if (flip) { cx = w - 1 - cx; }
      var rx = cx, ry = cy;
      if (rot === 1) { rx = h - 1 - cy; ry = cx; }
      else if (rot === 2) { rx = w - 1 - cx; ry = h - 1 - cy; }
      else if (rot === 3) { rx = cy; ry = w - 1 - cx; }
      var x = (ox + rx) % cols; if (x < 0) { x += cols; }
      var y = (oy + ry) % rows; if (y < 0) { y += rows; }
      cur[y * cols + x] = 1;
    }
  }

  function fillSoup(x0, y0, w, h, density) {
    for (var y = y0; y < y0 + h; y++) {
      if (y < 0 || y >= rows) { continue; }
      for (var x = x0; x < x0 + w; x++) {
        if (x < 0 || x >= cols) { continue; }
        if (Math.random() < density) { cur[y * cols + x] = 1; }
      }
    }
  }

  /* 左右镜像 + 上下镜像同时落子；镜像后仍必须落在允许的留白带内 */
  function inZones(zones, x, y) {
    for (var i = 0; i < zones.length; i++) {
      var b = zones[i];
      if (x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1) { return true; }
    }
    return false;
  }

  function setMirrored(x, y, zones) {
    var xs = [x, cols - 1 - x], ys = [y, rows - 1 - y];
    for (var a = 0; a < 2; a++) {
      for (var b = 0; b < 2; b++) {
        var px = xs[a], py = ys[b];
        if (px < 0 || px >= cols || py < 0 || py >= rows) { continue; }
        if (!inZones(zones, px, py)) { continue; }
        cur[py * cols + px] = 1;
      }
    }
  }

  /* 随机汤：在留白带里铺均匀的混沌（不规整，但不会留下大片纯黑） */
  function fillSoupBands(density) {
    var zones = bands();
    for (var i = 0; i < zones.length; i++) {
      var b = zones[i];
      fillSoup(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0, density);
    }
  }

  /* 对称汤：只在基本域（左带的上半）铺，镜像到其余三块，密度才不会被翻倍 */
  function fillMirrorSoup(density) {
    var zones = bands();
    var z = zones[0];
    var xEnd = Math.min(z.x1, Math.ceil(cols / 2));
    var yEnd = Math.min(z.y1, Math.ceil(rows / 2));
    for (var y = z.y0; y < yEnd; y++) {
      for (var x = z.x0; x < xEnd; x++) {
        if (Math.random() >= density) { continue; }
        setMirrored(x, y, zones);
      }
    }
  }

  /* 随机散落的滑翔机群：位置、朝向都随机，互相撞出各种结构 */
  function seedGliders() {
    var zones = bands();
    var dirs = ['dr', 'dl', 'ur', 'ul'];
    var count = 30 + Math.floor(Math.random() * 16);
    var placed = [], done = 0, tries = 0;
    while (done < count && tries < count * 40) {
      tries++;
      var spot = pickSpot(zones, 3, 3);
      if (!spot) { break; }
      if (overlaps(placed, spot.x, spot.y, 3, 3, 5)) { continue; }
      putGlider(spot.x, spot.y, dirs[Math.floor(Math.random() * 4)]);
      placed.push({ x: spot.x, y: spot.y, w: 3, h: 3 });
      done++;
    }
  }

  /* 散落一份：随机取点、随机朝向、与已放置的保持间距；放成功返回 true */
  function scatterOne(p, zones, placed, gap) {
    parsePattern(p);
    var rot = Math.floor(Math.random() * 4);
    var flip = Math.random() < 0.5;
    var size = patternSize(p, rot);
    var spot = pickSpot(zones, size.w, size.h);
    if (!spot) { return false; }
    if (overlaps(placed, spot.x, spot.y, size.w, size.h, gap)) { return false; }
    drawPattern(p, spot.x, spot.y, rot, flip);
    placed.push({ x: spot.x, y: spot.y, w: size.w, h: size.h });
    return true;
  }

  function patternByName(name) {
    for (var i = 0; i < PATTERNS.length; i++) {
      if (PATTERNS[i].name === name && PATTERNS[i].ascii) { return PATTERNS[i]; }
    }
    return null;
  }

  /* 随机散落：份数带随机系数，位置按面积加权随机取，朝向 8 选 1，互不重叠 */
  function scatterPattern(p) {
    parsePattern(p);
    var zones = bands();
    var count = Math.max(1, Math.round((p.copies || 8) * (0.6 + Math.random() * 0.9)));
    var gap = Math.max(2, Math.round(Math.min(p.w, p.h) * 0.6));
    var placed = [], done = 0, tries = 0;
    while (done < count && tries < count * 40) {
      tries++;
      if (scatterOne(p, zones, placed, gap)) { done++; }
    }
    /* 极端窄屏下留白带塞不进这个图案：退化成整屏随便放一份，别留空网格 */
    if (done === 0) {
      var s0 = patternSize(p, 0);
      if (s0.w <= cols && s0.h <= rows) {
        drawPattern(
          p,
          Math.floor(Math.random() * (cols - s0.w + 1)),
          Math.max(1, Math.floor(Math.random() * (rows - s0.h))),
          0,
          Math.random() < 0.5
        );
      }
    }
  }

  /* 长寿种子混搭：每次随机挑一种，散落地播一批，谁炸成什么全看缘分 */
  function seedMix() {
    var zones = bands();
    var count = 22 + Math.floor(Math.random() * 14);
    var placed = [], done = 0, tries = 0;
    while (done < count && tries < count * 40) {
      tries++;
      var p = patternByName(MIX[Math.floor(Math.random() * MIX.length)]);
      if (p && scatterOne(p, zones, placed, 3)) { done++; }
    }
    if (done === 0) { scatterPattern(patternByName(MIX[0])); }
  }

  function seedKind(p) {
    if (p.kind === 'soup') { fillSoupBands(p.density); }
    else if (p.kind === 'mirror-soup') { fillMirrorSoup(p.density); }
    else if (p.kind === 'gliders') { seedGliders(); }
    else if (p.kind === 'mix') { seedMix(); }
    else { scatterPattern(p); }
  }

  /* ------------------------------------------------------------------ *
   * 初始化模式：预设图案播撒 vs 完全随机位置初始化
   * ------------------------------------------------------------------ */
  /* 完全随机位置初始化模式：在整个网格中按指定密度纯随机分布活细胞方块 */
  function seedRandomMode(density) {
    var d = (typeof density === 'number' && density >= 0 && density <= 1)
      ? density
      : ((typeof cfg.randomDensity === 'number' && cfg.randomDensity >= 0 && cfg.randomDensity <= 1) ? cfg.randomDensity : 0.15);
    var startY = (cfg.avoidHeader !== false) ? Math.max(0, Math.min(rows, Math.round(SAFE_TOP_PX / cell))) : 0;
    for (var y = startY; y < rows; y++) {
      var rowOffset = y * cols;
      for (var x = 0; x < cols; x++) {
        if (Math.random() < d) {
          cur[rowOffset + x] = 1;
        }
      }
    }
    if (ROOT.setAttribute) { ROOT.setAttribute('data-life-preset', 'full-random'); }
    countPopulation();
    return 'full-random';
  }

  /* 现有预设图案模式：从预设库中加权选择并散落播撒 */
  function seedPresetMode() {
    var p = pickPattern();
    seedKind(p);
    if (ROOT.setAttribute) { ROOT.setAttribute('data-life-preset', p.name); }
    countPopulation();
    return p.name;
  }

  function seed() {
    var n = cols * rows, i;
    for (i = 0; i < n; i++) { cur[i] = 0; buf[i] = 0; age[i] = 0; frozen[i] = 0; prevSig[i] = 0; }

    var mode = (cfg.initMode || 'preset').toLowerCase();
    if (mode === 'random') {
      return seedRandomMode(cfg.randomDensity);
    } else {
      return seedPresetMode();
    }
  }

  function seedPreset(name) {
    for (var i = 0; i < PATTERNS.length; i++) {
      if (PATTERNS[i].name === name) {
        var n = cols * rows;
        for (var k = 0; k < n; k++) { cur[k] = 0; buf[k] = 0; age[k] = 0; frozen[k] = 0; prevSig[k] = 0; }
        seedKind(PATTERNS[i]);
        countPopulation();
        return true;
      }
    }
    return false;
  }

  /* 画面静止时补一小块随机汤，同样只补在留白带里 */
  function injectSoup() {
    var zones = bands();
    var z = zones[Math.floor(Math.random() * zones.length)];
    var bw = z.x1 - z.x0, bh = z.y1 - z.y0;
    var w = Math.min(bw, Math.max(10, Math.round(bw * 0.6)));
    var h = Math.min(bh, Math.max(10, Math.round(rows * 0.18)));
    fillSoup(
      z.x0 + Math.floor(Math.random() * Math.max(1, bw - w + 1)),
      z.y0 + Math.floor(Math.random() * Math.max(1, bh - h + 1)),
      w, h, 0.34
    );
  }

  function countPopulation() {
    pop = 0;
    for (var i = 0; i < cur.length; i++) { if (cur[i]) { pop++; } }
    return pop;
  }

  /* ------------------------------------------------------------------ *
   * 演化 + 绘制
   * 规则：标准 B3/S23，外加「局部冻结清除」与「抖动老化」两条（见 MAX_AGE）。
   * ------------------------------------------------------------------ */
  function stepOnce() {
    pop = 0;
    changed = 0;
    var aging = MAX_AGE > 0;
    for (var y = 0; y < rows; y++) {
      var yUp = ((y + rows - 1) % rows) * cols;
      var yDn = ((y + 1) % rows) * cols;
      var yMid = y * cols;
      for (var x = 0; x < cols; x++) {
        var xL = (x + cols - 1) % cols;
        var xR = (x + 1) % cols;
        var uL = cur[yUp + xL], uM = cur[yUp + x], uR = cur[yUp + xR];
        var mL = cur[yMid + xL], mR = cur[yMid + xR];
        var dL = cur[yDn + xL], dM = cur[yDn + x], dR = cur[yDn + xR];
        var i = yMid + x;
        var a = cur[i];
        var nb = uL + uM + uR + mL + mR + dL + dM + dR;

        /* 这一格的 3×3 邻域签名（9 位），用来判断「这块地方多久没动过了」 */
        var sig = uL | (uM << 1) | (uR << 2) | (mL << 3) | (mR << 4) |
                  (dL << 5) | (dM << 6) | (dR << 7) | (a << 8);
        var f;
        if (sig === prevSig[i]) { f = frozen[i] + 1; } else { f = 0; prevSig[i] = sig; }
        frozen[i] = f;

        var live;
        if (a) {
          /* 冻结太久（静物：整块同代开始计时 → 整块同代消失）
             或者邻域一直在变却被活了太久（振荡子核心细胞）→ 都让它死 */
          var stale = aging && (f >= MAX_AGE || (f === 0 && age[i] >= MAX_AGE));
          live = ((nb === 2 || nb === 3) && !stale) ? 1 : 0;
        } else {
          live = (nb === 3) ? 1 : 0;
        }

        if (live) {
          buf[i] = 1;
          age[i] = a ? (age[i] + 1) : 0;
          pop++;
          if (!a) { changed++; }
        } else {
          buf[i] = 0;
          age[i] = 0;
          if (a) { changed++; }
        }
      }
    }
    var t = cur; cur = buf; buf = t;
    return pop;
  }

  /* 把网格写进 cols×rows 的位图，再整块最近邻放大铺满屏幕：
     一次 drawImage 搞定，且每个细胞都是纯白或纯黑的正方块。 */
  function render() {
    if (!cur || !pixels) { return; }
    var n = cols * rows;
    for (var i = 0; i < n; i++) {
      pixels[i] = cur[i] ? PX_CELL : PX_BG;
    }
    offCtx.putImageData(imgData, 0, 0);
    ctx.drawImage(off, 0, 0, cols, rows, 0, 0, cols * cell, rows * cell);
  }

  function frame(ts) {
    if (!running) { return; }
    if (!lastStep) { lastStep = ts; }
    if (ts - lastStep < STEP_MS) {
      rafId = global.requestAnimationFrame(frame);
      return;
    }
    lastStep = ts;
    stepOnce();
    render();

    /* 活性维持：默认已关闭（AUTO_REPLENISH = false），不在运行中自动刷新增添新方块。
       仅在没有保存的棋盘时初始化，换页和刷新都恢复已有棋盘。
       若在配置中开启 autoReplenish: true，则启用原有自动补种逻辑。 */
    if (AUTO_REPLENISH) {
      var floorPop = MIN_POP > 0 ? Math.round(cols * rows * MIN_POP) : 0;
      var quiet = changed * 12 < pop;
      if (pop === 0) {
        seed();
        reseeds++;
        render();
      } else if (floorPop > 0 && pop < floorPop) {
        injectSoup();
        injects++;
        still = 0;
      } else if (quiet) {
        still++;
        if (still > 8) { injectSoup(); stirs++; still = 0; }
      } else {
        still = 0;
      }
    }
    rafId = global.requestAnimationFrame(frame);
  }

  function start() {
    if (running) { return; }
    running = true;
    lastStep = 0;
    if (global.requestAnimationFrame) {
      rafId = global.requestAnimationFrame(frame);
    }
  }

  function stop() {
    running = false;
    if (rafId && global.cancelAnimationFrame) { global.cancelAnimationFrame(rafId); }
    rafId = 0;
  }

  /* ------------------------------------------------------------------ *
   * 尺寸与模式
   * ------------------------------------------------------------------ */
  function resize(state) {
    state = state || snapshotState() || readState();
    var w = global.innerWidth || 1024;
    var h = global.innerHeight || 768;
    var dpr = Math.min(global.devicePixelRatio || 1, 2);

    cell = computeCellSize(w, h);
    viewW = w;
    viewH = h;
    /* 用 floor 保证放大倍率是整数，像素块大小完全均匀（右侧/底部残留的窄条本来就是黑的） */
    cols = Math.max(1, Math.floor(w / cell));
    rows = Math.max(1, Math.floor(h / cell));
    var n = cols * rows;
    if (!hasCustomStepMs) {
      STEP_MS = n > 90000 ? 80 : (n > 30000 ? 60 : 70);
    }

    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    canvas.style.backgroundColor = BG_COLOR_STR;
    if (ctx.setTransform) { ctx.setTransform(dpr, 0, 0, dpr, 0, 0); }
    ctx.imageSmoothingEnabled = false;
    if ('webkitImageSmoothingEnabled' in ctx) { ctx.webkitImageSmoothingEnabled = false; }
    if ('mozImageSmoothingEnabled' in ctx) { ctx.mozImageSmoothingEnabled = false; }
    ctx.fillStyle = BG_COLOR_STR;
    ctx.fillRect(0, 0, viewW, viewH);

    /* 网格分辨率的离屏位图 */
    if (!off) {
      off = doc.createElement('canvas');
      offCtx = off.getContext('2d');
    }
    off.width = cols;
    off.height = rows;
    imgData = offCtx.createImageData(cols, rows);
    pixels = new Uint32Array(imgData.data.buffer);

    cur = new Uint8Array(n);
    buf = new Uint8Array(n);
    age = new Uint16Array(n);
    frozen = new Uint16Array(n);
    prevSig = new Uint16Array(n);
    if (state) {
      /* 窗口大小改变时保留重叠区域，新增区域留空，不重新随机。 */
      var copyCols = Math.min(cols, state.cols);
      var copyRows = Math.min(rows, state.rows);
      for (var y = 0; y < copyRows; y++) {
        for (var x = 0; x < copyCols; x++) {
          var i = y * cols + x;
          var j = y * state.cols + x;
          cur[i] = state.cells[j];
          age[i] = state.ages[j];
          frozen[i] = state.frozen[j];
          prevSig[i] = state.signatures[j];
        }
      }
      still = state.still || 0;
      if (state.preset) { ROOT.setAttribute('data-life-preset', state.preset); }
      countPopulation();
    } else {
      seed();
    }
  }

  function updateToggle(life) {
    if (!toggle) { return; }
    var text = toggle.querySelector ? toggle.querySelector('.bg-toggle-text') : null;
    var label = life ? '纯色背景' : '生命游戏底纹';
    if (text) { text.textContent = label; } else { toggle.textContent = label; }
    var tip = life ? '切换到不带底纹的纯色背景' : '打开康威生命游戏底纹';
    toggle.setAttribute('title', tip);
    toggle.setAttribute('aria-label', tip);
    toggle.setAttribute('aria-pressed', life ? 'true' : 'false');
    toggle.setAttribute('data-mode', life ? MODE_LIFE : MODE_WHITE);
  }

  function applyMode(mode, opts) {
    opts = opts || {};
    var life = mode === MODE_LIFE;
    if (life) {
      ROOT.classList.add('life-mode');
      if (!cur || viewW !== (global.innerWidth || 1024) || viewH !== (global.innerHeight || 768)) {
        resize();
      }
      render();
      start();
    } else {
      ROOT.classList.remove('life-mode');
      stop();
      saveState();
    }
    updateToggle(life);
    if (opts.persist) { saveMode(mode); }
  }

  function onResize() {
    if (resizeTimer) { global.clearTimeout(resizeTimer); }
    resizeTimer = global.setTimeout(function () {
      resizeTimer = 0;
      if (!running) { return; }
      resize();
      render();
    }, 200);
  }

  /* ------------------------------------------------------------------ *
   * 启动
   * ------------------------------------------------------------------ */
  if (toggle) {
    toggle.addEventListener('click', function () {
      var life = ROOT.classList.contains('life-mode');
      applyMode(life ? MODE_WHITE : MODE_LIFE, { persist: true });
    });
  }

  global.addEventListener('resize', onResize);
  global.addEventListener('pagehide', function () {
    stop();
    saveState();
  });
  global.addEventListener('pageshow', function (event) {
    if (!event.persisted) { return; }
    /* 后退恢复的页面可能带着旧棋盘，优先读取最近一页保存的状态。 */
    stop();
    resize(readState());
    applyMode(readMode());
  });
  doc.addEventListener('visibilitychange', function () {
    if (doc.hidden) {
      stop();
      saveState();
    } else if (ROOT.classList.contains('life-mode')) {
      lastStep = 0;
      start();
    }
  });

  global.addEventListener('themechange', updateColors);
  updateColors();
  applyMode(readMode());

  /* 调试接口：控制台里 __catrixLife.seedPreset('pulsar') 之类可以用 */
  global.__catrixLife = {
    version: '1.2.0',
    config: cfg,
    patterns: (function () {
      var a = [];
      for (var i = 0; i < PATTERNS.length; i++) { a.push(PATTERNS[i].name); }
      return a;
    })(),
    colors: { dead: BG_COLOR_STR, alive: CELL_COLOR_STR },
    parse: parsePattern,
    seed: seed,
    seedPreset: seedPreset,
    seedPresetMode: seedPresetMode,
    seedRandom: seedRandomMode,
    step: stepOnce,
    render: render,
    setMode: function (m) { applyMode(m === MODE_WHITE ? MODE_WHITE : MODE_LIFE, { persist: true }); },
    stats: function () {
      var stillCells = 0;
      for (var i = 0; i < cur.length; i++) { if (cur[i] && frozen[i] >= 4) { stillCells++; } }
      return {
        cols: cols, rows: rows, cell: cell, stepMs: STEP_MS,
        initMode: cfg.initMode || 'preset',
        autoReplenish: AUTO_REPLENISH,
        pop: pop, changed: changed, running: running,
        maxAge: MAX_AGE, minPop: MIN_POP,
        /* stillFrac：活细胞里有多少落在「已经 4 代没动过」的位置，用来衡量结壳程度 */
        stillFrac: pop ? +(stillCells / pop).toFixed(3) : 0,
        stirs: stirs, reseeds: reseeds, injects: injects
      };
    },
    debug: {
      resize: resize,
      /* 关掉补充规则就退回纯 B3/S23 */
      setMaxAge: function (n) { MAX_AGE = Math.max(0, n | 0); return MAX_AGE; },
      maxAge: function () { return MAX_AGE; },
      setMinPop: function (v) { MIN_POP = Math.max(0, +v || 0); return MIN_POP; },
      getCells: function () {
        var out = new Array(cols * rows);
        for (var i = 0; i < out.length; i++) { out[i] = cur[i]; }
        return out;
      },
      getAges: function () {
        var out = new Array(cols * rows);
        for (var i = 0; i < out.length; i++) { out[i] = age[i]; }
        return out;
      },
      getFrozen: function () {
        var out = new Array(cols * rows);
        for (var i = 0; i < out.length; i++) { out[i] = frozen[i]; }
        return out;
      },
      setCells: function (arr) {
        for (var i = 0; i < cur.length; i++) { cur[i] = arr[i] ? 1 : 0; age[i] = 0; frozen[i] = 0; prevSig[i] = 0; }
        countPopulation();
        return pop;
      },
      place: function (name, ox, oy, rot, flip) {
        for (var i = 0; i < PATTERNS.length; i++) {
          if (PATTERNS[i].name === name) {
            drawPattern(PATTERNS[i], ox, oy, rot || 0, !!flip);
            countPopulation();
            return pop;
          }
        }
        return -1;
      },
      bands: function () {
        return bands().map(function (b) { return { x0: b.x0, x1: b.x1, y0: b.y0, y1: b.y1 }; });
      },
      injectSoup: injectSoup,
      clear: function () {
        for (var i = 0; i < cur.length; i++) { cur[i] = 0; buf[i] = 0; age[i] = 0; frozen[i] = 0; prevSig[i] = 0; }
        pop = 0;
      }
    }
  };
})(typeof window !== 'undefined' ? window : this);
