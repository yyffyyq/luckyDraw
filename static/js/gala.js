(function () {
  const canvas = document.querySelector("#gala-canvas");
  const phaseNode = document.querySelector("#gala-phase");
  const namesNode = document.querySelector("#names-data");
  if (!canvas || !namesNode) return;

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let names = [];
  try {
    names = JSON.parse(namesNode.textContent || "[]").filter(Boolean);
  } catch (err) {
    names = [];
  }
  if (!names.length) names = ["抽奖台"];

  const ctx = canvas.getContext("2d", { alpha: false });
  let width = 0;
  let height = 0;
  let particles = [];
  let formLayout = null;
  let plate = null;
  let maskPlate = null;
  let phase = "rotate";
  let phaseStart = 0;
  let phaseDur = 9000;
  let fieldSpin = 0.22;
  let turn = 0;
  let mode = "idle";
  let prizeText = "";
  let winnerName = "";
  let winnerReady = false;
  let nameAnnounced = false;
  let countLeft = 0;
  const IDLE_WORDS = ["2027", "锦途年会", "测试内容"];
  let idleIndex = 0;

  function idleWord() {
    return IDLE_WORDS[idleIndex] || "2027";
  }

  function isIdleWord(text) {
    return IDLE_WORDS.indexOf(text) >= 0;
  }

  const PHASE_LABEL = {
    rotate: "姓名旋转",
    gather: "汇成字样",
    hold: "字样",
    expand: "姓名散开",
    spread: "快速散开",
    whirl: "快速旋转",
    "prize-in": "汇成奖项",
    "prize-hold": "奖项",
    "count-burst": "倒计时散开",
    "count-in": "倒计时聚拢",
    "count-hold": "倒计时",
    "name-in": "汇成姓名",
    "name-hold": "中奖人",
  };

  function countSeconds(level) {
    const text = level || "";
    if (text.indexOf("幸运") === 0 || text === "参与奖") return 3;
    if (text.indexOf("三等") === 0) return 5;
    if (text.indexOf("二等") === 0) return 7;
    if (text.indexOf("一等") === 0 || text.indexOf("特等") === 0) return 8;
    return 5;
  }

  function rand(min, max) {
    return min + Math.random() * (max - min);
  }

  function easeOutCubic(t) {
    return 1 - Math.pow(1 - t, 3);
  }

  function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function dockPad() {
    const bar = document.querySelector(".draw-bar");
    const bottom = bar ? Math.ceil(bar.getBoundingClientRect().height) + 22 : 110;
    return { right: 0, bottom: bottom };
  }

  function contentTop() {
    const canvasRect = canvas.getBoundingClientRect();
    let top = 0;
    [".gala-title", "#current-prize"].forEach((selector) => {
      const node = document.querySelector(selector);
      if (!node || node.hidden) return;
      const rect = node.getBoundingClientRect();
      if (rect.height < 1) return;
      top = Math.max(top, rect.bottom - canvasRect.top);
    });
    return top + Math.max(36, height * 0.035);
  }

  function formBox(text) {
    const pad = dockPad();
    const stageW = Math.max(240, width - pad.right);
    if (text === "2027") {
      const stageH = Math.max(180, height - pad.bottom);
      const boxW = Math.max(240, Math.min(stageW * 0.86, 1280));
      const boxH = Math.max(180, Math.min(stageH * 0.62, 640));
      return { boxW: boxW, boxH: boxH, ox: (stageW - boxW) / 2, oy: height * 0.2 };
    }
    if (isIdleWord(text)) {
      const top = contentTop();
      const left = 52;
      const stageH = Math.max(180, height - pad.bottom - top);
      const innerW = Math.max(240, stageW - left - 16);
      const boxW = Math.max(280, Math.min(innerW * 0.96, 1280));
      const boxH = Math.max(180, Math.min(stageH * 0.84, 640));
      return { boxW: boxW, boxH: boxH, ox: left + (innerW - boxW) / 2, oy: top + Math.max(0, (stageH - boxH) * 0.38) };
    }
    const top = contentTop();
    const stageH = Math.max(180, height - pad.bottom - top);
    const count = Math.max(Array.from(text || "").length, 1);
    const boxW = Math.max(220, Math.min(stageW * (count > 3 ? 0.84 : 0.76), 1200));
    const boxH = Math.max(160, Math.min(stageH * 0.86, 620));
    return { boxW: boxW, boxH: boxH, ox: (stageW - boxW) / 2, oy: top + Math.max(0, (stageH - boxH) * 0.5) };
  }

  function measureGlyphs(text, boxW, boxH) {
    const glyphs = Array.from(text || "2027");
    const count = Math.max(glyphs.length, 1);
    const latin = /^[\d\sA-Za-z]+$/.test(text || "");
    const fontSize = latin
      ? Math.min(boxW / Math.max(2.8, count * 0.86), boxH * 0.82)
      : Math.min(boxW / Math.max(1.55, count * 0.98), boxH * 0.82);
    const font = "700 " + fontSize.toFixed(1) + 'px "Microsoft YaHei", "PingFang SC", sans-serif';
    ctx.save();
    ctx.font = font;
    const widths = glyphs.map((ch) => ctx.measureText(ch).width);
    ctx.restore();
    const gap = fontSize * 0.1;
    const total = widths.reduce((sum, item) => sum + item, 0) + gap * (glyphs.length - 1);
    let cursor = (boxW - total) / 2;
    return {
      text: text,
      fontSize: fontSize,
      font: font,
      boxW: boxW,
      boxH: boxH,
      glyphs: glyphs.map((ch, index) => {
        const x = cursor + widths[index] / 2;
        cursor += widths[index] + gap;
        return { ch: ch, x: x, y: boxH * 0.52 };
      }),
    };
  }

  function rasterPoints(layout, budget) {
    const off = document.createElement("canvas");
    off.width = Math.max(20, Math.round(layout.boxW));
    off.height = Math.max(20, Math.round(layout.boxH));
    const pen = off.getContext("2d", { willReadFrequently: true });
    pen.clearRect(0, 0, off.width, off.height);
    pen.font = layout.font;
    pen.textAlign = "center";
    pen.textBaseline = "middle";
    pen.lineJoin = "round";
    pen.fillStyle = "#fff";
    pen.strokeStyle = "#fff";
    const slogan = isIdleWord(layout.text) && layout.text !== "2027";
    pen.lineWidth = slogan ? Math.max(1.2, layout.fontSize * 0.014) : Math.max(2, layout.fontSize * 0.035);
    layout.glyphs.forEach((glyph) => {
      pen.strokeText(glyph.ch, glyph.x, glyph.y);
      pen.fillText(glyph.ch, glyph.x, glyph.y);
    });
    const step = slogan
      ? Math.max(3, Math.round(layout.fontSize / 58))
      : Math.max(5, Math.round(layout.fontSize / 42));
    const data = pen.getImageData(0, 0, off.width, off.height).data;
    const points = [];
    for (let y = 0; y < off.height; y += step) {
      for (let x = 0; x < off.width; x += step) {
        if (data[(y * off.width + x) * 4 + 3] > 40) points.push({ x: x, y: y });
      }
    }
    const cap = Math.max(280, budget || 900);
    if (points.length > cap) {
      const stride = Math.ceil(points.length / cap);
      return points.filter((_, index) => index % stride === 0);
    }
    return points;
  }

  function composeForm(text) {
    const box = formBox(text);
    const layout = measureGlyphs(text, box.boxW, box.boxH);
    layout.ox = box.ox;
    layout.oy = box.oy;
    const budget = text === "2027"
      ? Math.round(Math.min(980, Math.max(360, (box.boxW * box.boxH) / 820)))
      : isIdleWord(text)
        ? Math.max(particles.length || 640, 640)
        : Math.max(particles.length || 520, 520);
    const points = rasterPoints(layout, budget).map((point) => ({ x: point.x + box.ox, y: point.y + box.oy }));
    return { layout: layout, points: points };
  }

  function glyphPoints() {
    const built = composeForm(mode === "draw" ? "2027" : idleWord());
    formLayout = built.layout;
    return built.points;
  }

  function placeForm(text) {
    const built = composeForm(text);
    formLayout = built.layout;
    if (!built.points.length || !particles.length) return;
    const fit = Math.min(1, Math.max(0.72, (width - dockPad().right) / 1280));
    const slogan = isIdleWord(text) && text !== "2027";
    const pile = text !== "2027";
    const spread = pile ? Math.max(1.2, built.layout.fontSize * (slogan ? 0.003 : 0.006)) : 0;
    const sloganSize = Math.max(11, Math.min(16, built.layout.fontSize * 0.07));
    particles.forEach((item, index) => {
      const point = built.points[index % built.points.length];
      item.formX = point.x + (pile ? rand(-spread, spread) : 0);
      item.formY = point.y + (pile ? rand(-spread * 0.6, spread * 0.6) : 0);
      item.formSize = slogan ? sloganSize : pile ? 15 * fit : (item.baseFormSize || item.formSize);
      item.formColor = pile ? (index % 4 === 0 ? "#fffdf8" : "#fff0c4") : item.baseFormColor;
    });
  }

  const heroSpots = [];

  function scatterPoint(isHero) {
    const pad = dockPad();
    let spot = { x: width / 2, y: height / 2 };
    for (let attempt = 0; attempt < 28; attempt += 1) {
      spot = {
        x: rand(width * 0.04, Math.max(width * 0.2, width - pad.right - 20)),
        y: rand(height * 0.15, Math.max(height * 0.32, height - pad.bottom - height * 0.08)),
      };
      if (!isHero) return spot;
      const crowded = heroSpots.some((other) => Math.hypot(other.x - spot.x, other.y - spot.y) < 150);
      if (!crowded) break;
    }
    if (isHero) heroSpots.push(spot);
    return spot;
  }

  function createParticles(points) {
    heroSpots.length = 0;
    const bag = names.slice();
    for (let i = bag.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const swap = bag[i];
      bag[i] = bag[j];
      bag[j] = swap;
    }
    const padNow = dockPad();
    const cx = (width - padNow.right) / 2;
    const cy = (height - padNow.bottom) * 0.5;
    const fit = Math.min(1, Math.max(0.55, (width - padNow.right) / 1280));
    particles = points.map((point, index) => {
        const hero = index < 18;
        const mid = index < 80;
        const scatter = scatterPoint(hero);
        const gold = hero ? Math.random() < 0.55 : Math.random() < 0.22;
        return {
          name: bag[index % bag.length],
          hero: hero,
          scatterX: scatter.x,
          scatterY: scatter.y,
          formX: point.x,
          formY: point.y,
          fromX: cx + rand(-24, 24),
          fromY: cy + rand(-16, 16),
          x: cx,
          y: cy,
          scatterSize: (hero ? rand(44, 66) : mid ? rand(22, 34) : index < 220 ? rand(15, 21) : rand(11, 14)) * fit,
          formSize: rand(11, 13),
          baseFormSize: 0,
          sizeNow: 8,
          color: gold ? "#f6d98a" : hero ? "#fffaf3" : "rgba(255, 236, 220, " + rand(0.4, 0.88).toFixed(2) + ")",
          formColor: gold ? "#f8e7b0" : "#fff6e4",
          baseFormColor: gold ? "#f8e7b0" : "#fff6e4",
          dotColor: gold || hero ? "#f6d98a" : "#fff1d6",
          seed: Math.random() * Math.PI * 2,
          dotR: rand(1.6, 3.1),
        baseAngle: 0,
        baseR: 1,
        out: rand(70, 170),
      };
    });
    particles.forEach((item) => {
      item.baseFormSize = item.formSize;
    });
    assignSphere();
  }

  function activeText() {
    if (mode !== "draw") return idleWord();
    if ((phase === "name-in" || phase === "name-hold") && winnerName) return winnerName;
    if (phase === "count-burst" || phase === "count-in" || phase === "count-hold") return String(Math.max(countLeft, 1));
    return prizeText || "2027";
  }

  function retarget() {
    const points = glyphPoints();
    if (!points.length) return;
    if (!particles.length || Math.abs(particles.length - points.length) > 80) {
      createParticles(points);
    } else {
      particles.forEach((item, index) => {
        const point = points[index % points.length];
        item.formX = point.x;
        item.formY = point.y;
      });
    }
    const text = activeText();
    if (text !== "2027") placeForm(text);
  }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const nextW = Math.max(1, rect.width);
    const nextH = Math.max(1, rect.height);
    const prevW = width || nextW;
    const prevH = height || nextH;
    width = nextW;
    height = nextH;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!particles.length) {
      createParticles(glyphPoints());
      return;
    }
    const sx = width / prevW;
    const sy = height / prevH;
    particles.forEach((item) => {
      item.scatterX *= sx;
      item.scatterY *= sy;
      item.fromX *= sx;
      item.fromY *= sy;
      item.x *= sx;
      item.y *= sy;
    });
    retarget();
  }

  function stageCenter() {
    const pad = dockPad();
    return { cx: (width - pad.right) / 2, cy: (height - pad.bottom) * 0.5 };
  }

  function armBurst() {
    const center = stageCenter();
    particles.forEach((item) => {
      const pose = projectSphere(item, turn);
      const dx = pose.x - center.cx;
      const dy = pose.y - center.cy;
      item.burstX = center.cx + dx * 1.28;
      item.burstY = center.cy + dy * 1.12;
      item.burstSize = pose.size;
      item.burstAlpha = Math.max(pose.alpha, 0.4);
    });
  }

  function announce() {
    if (nameAnnounced) return;
    nameAnnounced = true;
    window.dispatchEvent(new CustomEvent("gala-shown"));
  }

  function syncChrome() {
    const reveal = phase === "prize-in" || phase === "prize-hold" || phase === "count-in" || phase === "count-hold" || phase === "name-in" || phase === "name-hold";
    document.body.classList.toggle("is-reveal", reveal);
  }

  function enter(next, dur) {
    particles.forEach((item) => {
      item.fromX = item.x;
      item.fromY = item.y;
      item.fromSize = item.sizeNow || item.scatterSize;
      item.fromAlpha = item.alpha == null ? 1 : item.alpha;
    });
    if (next === "spread" || next === "count-burst") armBurst();
    if (next === "gather") placeForm(idleWord());
    if (next === "prize-in") placeForm(prizeText || "奖项");
    if (next === "count-in") placeForm(String(Math.max(countLeft, 1)));
    if (next === "name-in") placeForm(winnerName || prizeText || "2027");
    phase = next;
    phaseStart = performance.now();
    phaseDur = dur;
    if (phaseNode) phaseNode.textContent = next === "count-hold" ? String(countLeft) : (PHASE_LABEL[next] || "");
    syncChrome();
    if (next === "name-hold") announce();
  }

  function sphereRadius() {
    const pad = dockPad();
    return Math.min(width - pad.right, height - pad.bottom) * 0.46;
  }

  function assignSphere() {
    const count = particles.length;
    const golden = Math.PI * (3 - Math.sqrt(5));
    const order = particles.map((_, index) => index);
    for (let i = count - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const swap = order[i];
      order[i] = order[j];
      order[j] = swap;
    }
    particles.forEach((item, index) => {
      const slot = order[index];
      item.lat = count === 1 ? 0 : 1 - (slot / (count - 1)) * 2;
      item.lon = golden * slot;
      item.z = 0;
      item.alpha = 1;
    });
  }

  function projectSphere(item, angle) {
    const pad = dockPad();
    const cx = (width - pad.right) / 2;
    const cy = (height - pad.bottom) * 0.5;
    const rx = Math.max(180, (width - pad.right) * 0.64);
    const ry = Math.max(140, (height - pad.bottom) * 0.5);
    const ring = Math.sqrt(Math.max(0, 1 - item.lat * item.lat));
    const lon = item.lon + angle;
    const x3 = Math.sin(lon) * ring * rx;
    const y3 = item.lat * ry;
    const z3 = Math.cos(lon) * ring * rx;
    const camera = rx * 2.45;
    const scale = camera / (camera - z3);
    const front = (z3 / rx + 1) / 2;
    return {
      x: cx + x3 * scale,
      y: cy + y3 * scale,
      z: z3,
      front: front,
      size: item.scatterSize * (0.58 + scale * 0.48),
      alpha: front < 0.3 ? 0 : Math.min(1, 0.16 + (front - 0.3) * 1.55),
    };
  }

  function restart() {
    const pad = dockPad();
    const cx = (width - pad.right) / 2;
    const cy = (height - pad.bottom) * 0.5;
    heroSpots.length = 0;
    particles.forEach((item) => {
      const spot = scatterPoint(item.hero);
      item.scatterX = spot.x;
      item.scatterY = spot.y;
      item.fromX = cx + rand(-28, 28);
      item.fromY = cy + rand(-18, 18);
      item.x = item.fromX;
      item.y = item.fromY;
      item.sizeNow = 8;
    });
    enter("rotate", rand(8000, 10000));
  }

  function applySpin(angle) {
    particles.forEach((item) => {
      const pose = projectSphere(item, angle);
      item.x = pose.x;
      item.y = pose.y;
      item.z = pose.z;
      item.alpha = pose.alpha;
      item.sizeNow = pose.size;
    });
  }

  function pullToForm(e) {
    particles.forEach((item) => {
      item.x = item.fromX + (item.formX - item.fromX) * e;
      item.y = item.fromY + (item.formY - item.fromY) * e;
      item.sizeNow = item.fromSize + (item.formSize - item.fromSize) * e;
      item.alpha = item.fromAlpha + (1 - item.fromAlpha) * e;
      item.z = 0;
    });
  }

  function stickForm() {
    particles.forEach((item) => {
      item.x = item.formX;
      item.y = item.formY;
      item.sizeNow = item.formSize;
      item.alpha = 1;
      item.z = 0;
    });
  }

  function update(now) {
    const elapsed = now - phaseStart;
    const t = phaseDur <= 0 ? 1 : Math.min(1, elapsed / phaseDur);

    if (phase === "rotate" || phase === "whirl" || phase === "draw-spin") {
      const speed = phase === "rotate" ? fieldSpin : phase === "whirl" ? 1.9 : 2.6;
      const angle = turn + (elapsed / 1000) * speed;
      applySpin(angle);
      if (reduced) return;
      if (t < 1) return;
      turn += (phaseDur / 1000) * speed;
      if (phase === "rotate") enter("gather", 2400);
      else if (phase === "whirl") enter("prize-in", 880);
      else if (winnerReady) enter("name-in", 1100);
      else {
        phaseStart = now;
        phaseDur = 400;
      }
    } else if (phase === "gather" || phase === "prize-in" || phase === "name-in" || phase === "count-in") {
      pullToForm(easeInOutCubic(t));
      if (t < 1) return;
      if (phase === "gather") enter("hold", rand(3000, 4000));
      else if (phase === "prize-in") enter("prize-hold", 1100);
      else if (phase === "count-in") enter("count-hold", 400);
      else enter("name-hold", 86400000);
    } else if (phase === "hold" || phase === "prize-hold" || phase === "name-hold" || phase === "count-hold") {
      stickForm();
      if (reduced || t < 1) return;
      if (phase === "hold") enter("expand", 2400);
      else if (phase === "prize-hold") {
        countLeft = countSeconds(prizeText);
        enter("count-burst", 240);
      } else if (phase === "count-hold") {
        countLeft -= 1;
        if (countLeft > 0) enter("count-burst", 240);
        else if (winnerReady) enter("name-in", 900);
        else {
          countLeft = 1;
          phaseStart = now;
          phaseDur = 200;
        }
      }
    } else if (phase === "expand") {
      const e = easeInOutCubic(t);
      particles.forEach((item) => {
        const pose = projectSphere(item, turn);
        item.x = item.formX + (pose.x - item.formX) * e;
        item.y = item.formY + (pose.y - item.formY) * e;
        item.sizeNow = item.formSize + (pose.size - item.formSize) * e;
        item.alpha = 1 + (pose.alpha - 1) * e;
        item.z = pose.z;
      });
      if (t >= 1) {
        idleIndex = (idleIndex + 1) % IDLE_WORDS.length;
        enter("rotate", rand(8000, 10000));
      }
    } else if (phase === "spread" || phase === "count-burst") {
      const e = easeOutCubic(t);
      particles.forEach((item) => {
        item.x = item.fromX + (item.burstX - item.fromX) * e;
        item.y = item.fromY + (item.burstY - item.fromY) * e;
        item.sizeNow = item.fromSize + (item.burstSize - item.fromSize) * e;
        item.alpha = item.fromAlpha + (item.burstAlpha - item.fromAlpha) * e;
        item.z = 0;
      });
      if (t < 1) return;
      if (phase === "spread") enter("whirl", 1100);
      else enter("count-in", 360);
    }
  }

  function drawBackdrop(now) {
    const sky = ctx.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, "#6d1016");
    sky.addColorStop(0.42, "#9a1c1e");
    sky.addColorStop(1, "#5c0c12");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    const glow = ctx.createRadialGradient(width * 0.48, height * 0.4, 20, width * 0.48, height * 0.42, width * 0.58);
    glow.addColorStop(0, "rgba(255, 186, 120, 0.16)");
    glow.addColorStop(1, "rgba(255, 186, 120, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "rgba(0, 0, 0, 0.18)";
    ctx.beginPath();
    ctx.ellipse(width * 0.5, height * 0.08, width * 0.7, height * 0.12, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawSilk(now) {
    const t = now / 1000;
    const base = height - dockPad().bottom - 6;
    ctx.beginPath();
    ctx.moveTo(0, height);
    for (let x = 0; x <= width; x += 10) {
      const y = base + Math.sin(x * 0.007 + t * 0.7) * 16 + Math.sin(x * 0.018 - t) * 8;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(width, height);
    ctx.closePath();
    const cloth = ctx.createLinearGradient(0, base - 20, 0, height);
    cloth.addColorStop(0, "#b42328");
    cloth.addColorStop(1, "#4a070c");
    ctx.fillStyle = cloth;
    ctx.fill();
    ctx.beginPath();
    for (let x = 0; x <= width; x += 10) {
      const y = base + Math.sin(x * 0.007 + t * 0.7) * 16 + Math.sin(x * 0.018 - t) * 8;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = "rgba(243, 215, 138, 0.9)";
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  function drawWordBase(pen, layout) {
    pen.font = layout.font;
    pen.textAlign = "center";
    pen.textBaseline = "middle";
    pen.lineJoin = "round";
    const slogan = isIdleWord(layout.text) && layout.text !== "2027";
    pen.lineWidth = slogan ? Math.max(1.2, layout.fontSize * 0.012) : Math.max(2, layout.fontSize * 0.028);
    pen.strokeStyle = "#e4bc58";
    pen.fillStyle = "#e4bc58";
    layout.glyphs.forEach((glyph) => {
      const x = glyph.x + layout.ox;
      const y = glyph.y + layout.oy;
      pen.strokeText(glyph.ch, x, y);
      pen.fillText(glyph.ch, x, y);
    });
  }

  function ensurePlate() {
    if (!plate || plate.width !== canvas.width || plate.height !== canvas.height) {
      plate = document.createElement("canvas");
      plate.width = canvas.width;
      plate.height = canvas.height;
    }
    return plate;
  }

  function ensureMask() {
    if (!maskPlate || maskPlate.width !== canvas.width || maskPlate.height !== canvas.height) {
      maskPlate = document.createElement("canvas");
      maskPlate.width = canvas.width;
      maskPlate.height = canvas.height;
    }
    return maskPlate;
  }

  function drawWrittenWord() {
    const dpr = canvas.width / width;
    const mask = ensureMask();
    const maskPen = mask.getContext("2d");
    maskPen.setTransform(1, 0, 0, 1, 0, 0);
    maskPen.globalCompositeOperation = "source-over";
    maskPen.globalAlpha = 1;
    maskPen.clearRect(0, 0, mask.width, mask.height);
    maskPen.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawWordBase(maskPen, formLayout);

    const board = ensurePlate();
    const pen = board.getContext("2d");
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.globalCompositeOperation = "source-over";
    pen.globalAlpha = 1;
    pen.clearRect(0, 0, board.width, board.height);
    pen.setTransform(dpr, 0, 0, dpr, 0, 0);
    pen.textAlign = "center";
    pen.textBaseline = "middle";
    particles.forEach((item) => {
      pen.fillStyle = item.formColor;
      pen.font = "700 " + Math.max(8, item.sizeNow).toFixed(1) + 'px "Microsoft YaHei", sans-serif';
      pen.fillText(item.name, item.x, item.y);
    });
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.globalCompositeOperation = "destination-in";
    pen.drawImage(mask, 0, 0);
    pen.globalCompositeOperation = "source-over";
    ctx.drawImage(board, 0, 0, width, height);
  }

  function drawFrame(now) {
    drawBackdrop(now);
    const written = formLayout && formLayout.text && formLayout.text !== "2027"
      && (phase === "prize-in" || phase === "prize-hold" || phase === "count-in" || phase === "count-hold" || phase === "name-in" || phase === "name-hold");
    const sloganText = formLayout && isIdleWord(formLayout.text) && formLayout.text !== "2027";
    const sloganHold = mode !== "draw" && phase === "hold" && sloganText;
    const gatherT = phaseDur <= 0 ? 1 : Math.min(1, (now - phaseStart) / phaseDur);
    const sloganSettle = mode !== "draw" && phase === "gather" && sloganText && gatherT > 0.72;
    if ((written && (phase === "prize-hold" || phase === "count-hold" || phase === "name-hold")) || sloganHold) {
      drawWrittenWord();
      ctx.globalAlpha = 1;
      drawSilk(now);
      return;
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const formed = phase === "gather" || phase === "hold" || phase === "prize-in" || phase === "name-in";
    const depth = phase === "rotate" || phase === "expand" || phase === "whirl" || phase === "draw-spin";
    const list = depth ? particles.slice().sort((a, b) => a.z - b.z) : particles;
    const settle = sloganSettle ? Math.min(1, (gatherT - 0.72) / 0.28) : 0;
    list.forEach((item) => {
      const baseAlpha = depth || phase === "gather" || phase === "prize-in" || phase === "name-in" ? (item.alpha == null ? 1 : item.alpha) : 1;
      ctx.globalAlpha = baseAlpha * (1 - settle);
      ctx.fillStyle = formed || written ? item.formColor : item.color;
      ctx.font = "700 " + Math.max(8, item.sizeNow).toFixed(1) + 'px "Microsoft YaHei", sans-serif';
      if (baseAlpha < 0.04) return;
      ctx.fillText(item.name, item.x, item.y);
    });
    if (settle > 0) {
      ctx.globalAlpha = settle;
      drawWrittenWord();
    }
    ctx.globalAlpha = 1;
    drawSilk(now);
  }

  function frame(now) {
    update(now);
    drawFrame(now);
    window.requestAnimationFrame(frame);
  }

  window.addEventListener("resize", resize);
  resize();
  function showForm(text, next) {
    placeForm(text);
    particles.forEach((item) => {
      item.x = item.formX;
      item.y = item.formY;
      item.sizeNow = item.formSize;
      item.alpha = 1;
    });
    phase = next;
    phaseStart = performance.now();
    phaseDur = 86400000;
    if (phaseNode) phaseNode.textContent = PHASE_LABEL[next] || "";
    syncChrome();
    if (next === "name-hold") announce();
    drawFrame(performance.now());
  }

  window.addEventListener("gala-draw", (event) => {
    if (mode === "draw" && phase !== "name-hold") return;
    mode = "draw";
    prizeText = (event.detail && event.detail.level) || "奖项";
    const tokens = event.detail && event.detail.tokens;
    if (tokens && tokens.length && particles.length) {
      particles.forEach((item, index) => {
        item.name = String(tokens[index % tokens.length]);
      });
    }
    winnerName = "";
    winnerReady = false;
    nameAnnounced = false;
    if (reduced) {
      showForm(prizeText, "prize-hold");
      return;
    }
    enter("spread", 460);
  });
  window.addEventListener("gala-winner", (event) => {
    winnerName = (event.detail && event.detail.name) || "";
    winnerReady = Boolean(winnerName);
    if (!winnerReady || !reduced) return;
    showForm(winnerName, "name-hold");
  });
  window.addEventListener("gala-resume", () => {
    if (mode !== "draw") return;
    mode = "idle";
    winnerReady = false;
    if (particles.length && names.length) {
      particles.forEach((item, index) => {
        item.name = names[index % names.length];
      });
    }
    nameAnnounced = false;
    idleIndex = 0;
    placeForm("2027");
    if (reduced) {
      applySpin(turn);
      phase = "rotate";
      if (phaseNode) phaseNode.textContent = PHASE_LABEL.rotate;
      syncChrome();
      drawFrame(performance.now());
      return;
    }
    enter("expand", 900);
  });
  if (reduced) {
    enter("rotate", 1);
    update(phaseStart + 1);
    drawFrame(phaseStart);
    return;
  }
  enter("rotate", rand(8000, 10000));
  window.requestAnimationFrame(frame);
})();
