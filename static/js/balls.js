(function () {
  const go = document.querySelector("#go");
  const prizeList = document.querySelector("#prize-list");
  const drawer = document.querySelector("#prize-drawer");
  const drawerToggle = document.querySelector("#prize-toggle");
  const prizePanel = document.querySelector("#prize-panel");
  const chamber = document.querySelector("#shake-chamber");
  const slots = document.querySelector("#shake-slots");
  const assign = document.querySelector("#shake-assign");
  const hint = document.querySelector("#shake-hint");
  const countInput = document.querySelector("#draw-count");
  const rosterNode = document.querySelector("#roster-data");
  if (!go || !prizeList || !chamber || !slots || !countInput) return;

  let roster = [];
  if (rosterNode) {
    try {
      roster = JSON.parse(rosterNode.textContent || "[]");
    } catch (err) {
      roster = [];
    }
  }

  let drawing = false;
  let rollTimer = null;
  let held = readHeld();
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (drawer && drawerToggle && prizePanel) {
    drawerToggle.addEventListener("click", () => {
      setDrawer(drawer.classList.contains("is-collapsed"));
    });
  }

  prizeList.addEventListener("click", (event) => {
    const button = event.target.closest(".prize-pick");
    if (!button || button.disabled || drawing) return;
    prizeList.querySelectorAll(".prize-pick").forEach((item) => {
      item.setAttribute("aria-pressed", item === button ? "true" : "false");
    });
    showCurrentPrize();
    syncCountLimit();
    if (!held) prepareIdle();
    clearError();
  });

  countInput.addEventListener("input", () => {
    syncCountLimit();
    if (!held && !drawing) prepareIdle();
  });

  go.addEventListener("click", async () => {
    if (drawing || go.disabled) return;
    const selected = prizeList.querySelector('.prize-pick[aria-pressed="true"]');
    if (!selected) {
      setDrawer(true);
      showError("先选一个还有剩余的奖。");
      return;
    }
    const count = drawCount();
    if (!count) {
      showError("先填写这一轮抽几人。");
      return;
    }
    drawing = true;
    go.disabled = true;
    clearError();
    setDrawer(false);
    const previous = held;
    held = null;
    startRoll(count);
    if (hint) hint.textContent = "红球正在摇";
    try {
      const response = await fetch("/api/ball-draw", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ prize_id: Number(selected.dataset.id), count: count }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data || !data.ok) {
        throw new Error((data && data.error) || "摇奖没有完成。");
      }
      const winners = data.winners || [];
      const used = {};
      winners.forEach((item) => { used[String(item.serial)] = true; });
      roster = roster.filter((item) => !used[String(item.serial)]);
      if (!reduced) await wait(1600);
      await reveal(winners);
      held = winners;
      sessionStorage.setItem("shake-held", JSON.stringify(winners));
      applyBoard(data.board, Number(selected.dataset.id));
      showHeldPrize(winners);
      if (hint) hint.textContent = winners.length ? "这一轮摇完了" : "这一轮没有摇出序号";
    } catch (err) {
      stopRoll();
      held = previous;
      if (held) {
        sessionStorage.setItem("shake-held", JSON.stringify(held));
        paintHeld(held);
      } else {
        sessionStorage.removeItem("shake-held");
        prepareIdle();
      }
      showError(err.message || "摇奖没有完成。");
    } finally {
      drawing = false;
      const reason = document.querySelector("#block-reason");
      go.disabled = Boolean(reason && !reason.hidden);
    }
  });

  function selectedPrize() {
    return prizeList.querySelector('.prize-pick[aria-pressed="true"]');
  }

  function maxCount() {
    const selected = selectedPrize();
    if (!selected) return 0;
    return Math.max(0, Number(selected.dataset.remaining || 0));
  }

  function syncCountLimit() {
    const max = maxCount();
    countInput.max = String(Math.max(1, max));
    let value = Number(countInput.value);
    if (!Number.isFinite(value) || value < 1) value = 1;
    if (max > 0 && value > max) value = max;
    countInput.value = String(value);
  }

  function drawCount() {
    syncCountLimit();
    const value = Number(countInput.value);
    if (!Number.isInteger(value) || value < 1) return 0;
    return value;
  }

  function poolSerials() {
    const labels = roster.map((item) => item.serial).filter(Boolean);
    return labels.length ? labels : ["—"];
  }

  function makeBall(text, rolling) {
    const ball = document.createElement("div");
    ball.className = rolling ? "red-ball is-rolling" : "red-ball";
    ball.textContent = text;
    ball.style.animationDelay = (Math.random() * 0.35).toFixed(2) + "s";
    return ball;
  }

  function prepareIdle() {
    stopRoll();
    const selected = selectedPrize();
    const count = selected ? drawCount() : 0;
    chamber.innerHTML = "";
    slots.innerHTML = "";
    if (assign) assign.innerHTML = "";
    for (let index = 0; index < count; index += 1) {
      chamber.appendChild(makeBall("", false));
      const slot = document.createElement("div");
      slot.className = "red-ball is-empty";
      slot.textContent = "—";
      slots.appendChild(slot);
    }
    if (hint) hint.textContent = count ? "选好奖项，点击开始摇奖" : "先选一个还有剩余的奖";
  }

  function startRoll(count) {
    stopRoll();
    chamber.innerHTML = "";
    slots.innerHTML = "";
    if (assign) assign.innerHTML = "";
    const serials = poolSerials();
    const balls = [];
    for (let index = 0; index < count; index += 1) {
      const ball = makeBall(serials[index % serials.length], !reduced);
      chamber.appendChild(ball);
      balls.push(ball);
      const slot = document.createElement("div");
      slot.className = "red-ball is-empty";
      slot.textContent = "—";
      slots.appendChild(slot);
    }
    if (reduced) return;
    rollTimer = window.setInterval(() => {
      balls.forEach((ball) => {
        ball.textContent = serials[Math.floor(Math.random() * serials.length)];
      });
    }, 80);
  }

  function stopRoll() {
    if (rollTimer) {
      window.clearInterval(rollTimer);
      rollTimer = null;
    }
    chamber.querySelectorAll(".red-ball").forEach((ball) => ball.classList.remove("is-rolling"));
  }

  function reveal(winners) {
    stopRoll();
    chamber.innerHTML = "";
    slots.innerHTML = "";
    if (assign) assign.innerHTML = "";
    return winners.reduce((chain, winner) => chain.then(() => new Promise((resolve) => {
      chamber.appendChild(makeBall(winner.serial, false));
      slots.appendChild(makeBall(winner.serial, false));
      if (assign) {
        assign.appendChild(assignItem(winner));
      }
      window.setTimeout(resolve, reduced ? 0 : 160);
    })), Promise.resolve());
  }

  function applyBoard(board, preferredId) {
    renderPrizes(board.prizes || [], preferredId);
    text("#status", "还可以抽 " + board.digest.remaining + " 份 · " + board.digest.waiting + " 人还没中");
    const reason = document.querySelector("#block-reason");
    reason.textContent = board.block_reason || "";
    reason.hidden = !board.block_reason;
    go.disabled = Boolean(board.block_reason);
  }

  function renderPrizes(prizes, preferredId) {
    if (!prizes.length) {
      prizeList.innerHTML = '<p class="empty">还没有幸运奖或三等奖。</p>';
      showCurrentPrize();
      prepareIdle();
      return;
    }
    const preferred = prizes.find((item) => item.id === preferredId && item.remaining > 0);
    const fallback = prizes.find((item) => item.remaining > 0);
    const picked = (preferred || fallback || {}).id;
    prizeList.innerHTML = '<div class="prize-list">' + prizes.map((item) => {
      const available = item.remaining > 0;
      const pressed = available && item.id === picked;
      const swatch = item.color ? ' style="background:' + esc(item.color) + '"' : "";
      return '<button type="button" class="prize-pick" data-id="' + Number(item.id) + '" data-ball="' + (item.ball ? "1" : "0") + '" data-pool="' + (item.pool ? "1" : "0") + '" data-remaining="' + Number(item.remaining) + '" aria-pressed="' + (pressed ? "true" : "false") + '"' + (available ? "" : " disabled") + '>'
        + '<span class="swatch"' + swatch + "></span>"
        + '<span class="prize-copy"><span class="prize-level">' + esc(item.level) + '</span><span class="prize-name">' + esc(item.name) + "</span></span>"
        + '<span class="prize-left">剩 ' + Number(item.remaining) + "</span></button>";
    }).join("") + "</div>";
    showCurrentPrize();
    syncCountLimit();
    if (held) paintHeld(held);
    else prepareIdle();
  }

  function readHeld() {
    try {
      const saved = JSON.parse(sessionStorage.getItem("shake-held") || "null");
      return Array.isArray(saved) && saved.length ? saved : null;
    } catch (err) {
      return null;
    }
  }

  function assignItem(winner) {
    const item = document.createElement("li");
    item.innerHTML = '<span class="rank">第' + esc(winner.rank) + '名</span>'
      + '<span class="serial">序号 ' + esc(winner.serial) + "</span>"
      + '<span class="gift">' + esc(winner.prize_name) + "</span>";
    return item;
  }

  function paintHeld(winners) {
    stopRoll();
    chamber.innerHTML = "";
    slots.innerHTML = "";
    if (assign) assign.innerHTML = "";
    winners.forEach((winner) => {
      chamber.appendChild(makeBall(winner.serial, false));
      slots.appendChild(makeBall(winner.serial, false));
      if (assign) {
        assign.appendChild(assignItem(winner));
      }
    });
    showHeldPrize(winners);
    if (hint) hint.textContent = "这一轮摇完了";
  }

  function showHeldPrize(winners) {
    const node = document.querySelector("#current-prize");
    if (!node || !winners.length) return;
    const labels = [];
    winners.forEach((winner) => {
      const label = winner.level + " · " + winner.prize_name;
      if (labels.indexOf(label) < 0) labels.push(label);
    });
    node.hidden = false;
    node.textContent = labels.length === 1 ? labels[0] : "幸运摇奖";
  }

  function showCurrentPrize() {
    const node = document.querySelector("#current-prize");
    if (!node) return;
    const selected = prizeList.querySelector('.prize-pick[aria-pressed="true"]');
    if (!selected) {
      node.hidden = true;
      node.textContent = "";
      return;
    }
    const level = selected.querySelector(".prize-level");
    const name = selected.querySelector(".prize-name");
    node.hidden = false;
    if (selected.dataset.pool === "1") {
      node.textContent = "幸运奖 · 礼物池";
      return;
    }
    node.textContent = (level ? level.textContent.trim() : "") + " · " + (name ? name.textContent.trim() : "");
  }

  function setDrawer(open) {
    if (!drawer || !drawerToggle || !prizePanel) return;
    drawer.classList.toggle("is-collapsed", !open);
    drawerToggle.setAttribute("aria-expanded", open ? "true" : "false");
    drawerToggle.textContent = open ? "收起" : "奖项";
    prizePanel.inert = !open;
  }

  function showError(message) {
    const node = document.querySelector("#draw-error");
    node.hidden = false;
    node.textContent = message;
  }

  function clearError() {
    const node = document.querySelector("#draw-error");
    node.hidden = true;
    node.textContent = "";
  }

  function text(selector, value) {
    document.querySelector(selector).textContent = value;
  }

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[char]));
  }

  function wait(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  showCurrentPrize();
  syncCountLimit();
  if (maxCount() > 0 && Number(countInput.value) === 1) {
    countInput.value = String(Math.min(15, maxCount()));
  }
  if (held) paintHeld(held);
  else prepareIdle();
})();
