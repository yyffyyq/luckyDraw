(function () {
  const go = document.querySelector("#go");
  const ticket = document.querySelector("#ticket");
  const prizeList = document.querySelector("#prize-list");
  const drawer = document.querySelector("#prize-drawer");
  const drawerToggle = document.querySelector("#prize-toggle");
  const prizePanel = document.querySelector("#prize-panel");
  const luckyShow = document.querySelector("#lucky-show");
  const ballMachine = document.querySelector("#ball-machine");
  const luckyResults = document.querySelector("#lucky-results");
  const luckyAssign = document.querySelector("#lucky-assign");
  const rosterNode = document.querySelector("#roster-data");
  if (!go || !ticket || !prizeList) return;

  let roster = [];
  if (rosterNode) {
    try {
      roster = JSON.parse(rosterNode.textContent || "[]");
    } catch (err) {
      roster = [];
    }
  }

  if (drawer && drawerToggle && prizePanel) {
    drawerToggle.addEventListener("click", () => {
      setDrawer(drawer.classList.contains("is-collapsed"));
    });
  }

  let drawing = false;
  let pending = null;
  let rollTimer = null;

  window.addEventListener("gala-shown", () => {
    if (pending) reveal(pending);
    pending = null;
    finishDraw();
  });

  prizeList.addEventListener("click", (event) => {
    const button = event.target.closest(".prize-pick");
    if (!button || button.disabled || drawing) return;
    prizeList.querySelectorAll(".prize-pick").forEach((item) => {
      item.setAttribute("aria-pressed", item === button ? "true" : "false");
    });
    showCurrentPrize();
    syncDrawButton();
    clearError();
  });

  go.addEventListener("click", async () => {
    if (drawing || go.disabled) return;
    const selected = drawablePrize();
    if (!selected) {
      setDrawer(true);
      showError("先选一个还有剩余的奖。");
      return;
    }
    const levelText = selected.querySelector(".prize-level").textContent.trim();
    if (selected.dataset.kind === "ball" || levelText.indexOf("幸运") === 0 || levelText.indexOf("三等") === 0) {
      showError("这个奖请到摇奖页抽取。");
      return;
    }
    drawing = true;
    go.disabled = true;
    pending = null;
    ticket.hidden = true;
    clearError();
    hideLucky();
    const level = selected.querySelector(".prize-level").textContent.trim();
    const kind = selected.dataset.kind;
    window.dispatchEvent(new CustomEvent("gala-draw", { detail: { level: level } }));
    try {
      const response = await fetch("/api/draw", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ prize_id: Number(selected.dataset.id) }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data || !data.ok) {
        throw new Error((data && data.error) || "抽奖没有完成。");
      }
      pending = data.result;
      applyBoard(data.board, Number(selected.dataset.id));
      const shown = kind === "phone" ? (data.result.display || data.result.name) : data.result.name;
      window.dispatchEvent(new CustomEvent("gala-winner", {
        detail: { name: shown },
      }));
    } catch (err) {
      pending = null;
      window.dispatchEvent(new CustomEvent("gala-resume"));
      showError(err.message || "抽奖没有完成。");
      finishDraw();
    }
  });

  async function drawLucky() {
    drawing = true;
    go.disabled = true;
    clearError();
    setDrawer(false);
    openLucky();
    startRoll();
    try {
      const response = await fetch("/api/lucky-draw", {
        method: "POST",
        headers: { Accept: "application/json" },
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data || !data.ok) {
        throw new Error((data && data.error) || "抽奖没有完成。");
      }
      const used = {};
      (data.winners || []).forEach((item) => { used[String(item.serial)] = true; });
      roster = roster.filter((item) => !used[String(item.serial)]);
      await revealBalls(data.winners || []);
      applyBoard(data.board, null);
    } catch (err) {
      hideLucky();
      showError(err.message || "抽奖没有完成。");
    } finally {
      stopRoll();
      finishDraw();
    }
  }

  function serialTokens(level) {
    const internalOnly = level.indexOf("二等") === 0;
    const rows = roster.filter((item) => !internalOnly || item.internal);
    const labels = rows.map((item) => item.serial).filter(Boolean);
    return labels;
  }

  function luckyCount() {
    let count = 0;
    prizeList.querySelectorAll(".prize-pick").forEach((button) => {
      if (button.dataset.kind !== "ball" || button.disabled) return;
      const left = button.querySelector(".prize-left");
      const match = left ? left.textContent.match(/\d+/) : null;
      count += match ? Number(match[0]) : 0;
    });
    return Math.min(15, count);
  }

  function syncGo() {
    const selected = prizeList.querySelector('.prize-pick[aria-pressed="true"]');
    if (selected && selected.dataset.kind === "ball") {
      const count = luckyCount();
      go.textContent = count > 0 ? "摇" + count + "位" : "抽一位";
      return;
    }
    go.textContent = "抽一位";
  }

  function openLucky() {
    if (!luckyShow) return;
    luckyShow.hidden = false;
    if (luckyResults) luckyResults.innerHTML = "";
    if (luckyAssign) luckyAssign.innerHTML = "";
  }

  function hideLucky() {
    if (luckyShow) luckyShow.hidden = true;
    stopRoll();
  }

  function poolSerials() {
    const labels = roster.map((item) => item.serial).filter(Boolean);
    return labels.length ? labels : ["01"];
  }

  function startRoll() {
    stopRoll();
    if (!ballMachine) return;
    const serials = poolSerials();
    ballMachine.innerHTML = "";
    const balls = [];
    for (let index = 0; index < 15; index += 1) {
      const ball = document.createElement("div");
      ball.className = "ball is-rolling";
      ball.textContent = serials[index % serials.length];
      ballMachine.appendChild(ball);
      balls.push(ball);
    }
    rollTimer = window.setInterval(() => {
      balls.forEach((ball) => {
        ball.textContent = serials[Math.floor(Math.random() * serials.length)];
      });
    }, 90);
  }

  function stopRoll() {
    if (rollTimer) {
      window.clearInterval(rollTimer);
      rollTimer = null;
    }
    if (ballMachine) {
      ballMachine.querySelectorAll(".ball").forEach((ball) => ball.classList.remove("is-rolling"));
    }
  }

  function revealBalls(winners) {
    stopRoll();
    if (ballMachine) ballMachine.innerHTML = "";
    if (luckyResults) luckyResults.innerHTML = "";
    if (luckyAssign) luckyAssign.innerHTML = "";
    return winners.reduce((chain, winner) => chain.then(() => new Promise((resolve) => {
      if (luckyResults) {
        const ball = document.createElement("div");
        ball.className = "ball";
        ball.textContent = winner.serial;
        luckyResults.appendChild(ball);
      }
      if (luckyAssign) {
        const item = document.createElement("li");
        item.textContent = "第" + winner.rank + "名  序号 " + winner.serial + "  " + winner.level + " · " + winner.prize_name;
        luckyAssign.appendChild(item);
      }
      window.setTimeout(resolve, 140);
    })), Promise.resolve());
  }

  function setDrawer(open) {
    if (!drawer || !drawerToggle || !prizePanel) return;
    drawer.classList.toggle("is-collapsed", !open);
    drawerToggle.setAttribute("aria-expanded", open ? "true" : "false");
    drawerToggle.textContent = open ? "收起" : "奖项";
    prizePanel.inert = !open;
  }

  function finishDraw() {
    drawing = false;
    syncDrawButton();
  }

  function reveal(result) {
    text("#ticket-kicker", "这一位");
    text("#ticket-name", result.kind === "phone" ? (result.display || result.name) : result.name);
    text("#ticket-prize", result.level + " · " + result.prize_name);
  }

  function applyBoard(board, preferredId) {
    renderPrizes(board.prizes, preferredId);
    text("#status", "还可以抽 " + board.digest.remaining + " 份 · " + board.digest.waiting + " 人还没中");
    const reason = document.querySelector("#block-reason");
    reason.textContent = board.block_reason || "";
    reason.hidden = !board.block_reason;
    syncDrawButton();
  }

  function selectedPrize() {
    return prizeList.querySelector('.prize-pick[aria-pressed="true"]');
  }

  function drawablePrize() {
    const selected = selectedPrize();
    return selected && !selected.disabled ? selected : null;
  }

  function syncDrawButton() {
    const reason = document.querySelector("#block-reason");
    const blocked = Boolean(reason && !reason.hidden);
    go.disabled = drawing || blocked || !drawablePrize();
    syncGo();
  }

  function showCurrentPrize() {
    const node = document.querySelector("#current-prize");
    if (!node) return;
    const selected = selectedPrize();
    if (!selected) {
      node.hidden = true;
      node.textContent = "";
      return;
    }
    const level = selected.querySelector(".prize-level");
    const name = selected.querySelector(".prize-name");
    node.hidden = false;
    node.textContent = (level ? level.textContent.trim() : "") + " · " + (name ? name.textContent.trim() : "");
  }

  function renderPrizes(prizes, preferredId) {
    if (!prizes.length) {
      prizeList.innerHTML = '<p class="empty">奖池是空的。到管理页添加奖品。</p>';
      showCurrentPrize();
      return;
    }
    prizes = prizes.filter((item) => {
      const level = String(item.level || "");
      return level.indexOf("幸运") !== 0 && level.indexOf("三等") !== 0;
    });
    const preferred = preferredId == null
      ? null
      : prizes.find((item) => Number(item.id) === Number(preferredId));
    const fallback = prizes.find((item) => item.remaining > 0);
    const picked = preferred ? preferred.id : (fallback ? fallback.id : null);
    prizeList.innerHTML = '<div class="prize-list">' + prizes.map((item) => {
      const available = item.remaining > 0;
      const pressed = picked != null && Number(item.id) === Number(picked);
      const swatch = item.color ? ' style="background:' + esc(item.color) + '"' : "";
      return '<button type="button" class="prize-pick" data-id="' + Number(item.id) + '" data-kind="' + esc(item.kind || "name") + '" data-level-number="' + Number(item.level_number || 0) + '" aria-pressed="' + (pressed ? "true" : "false") + '"' + (available ? "" : " disabled") + '>'
        + '<span class="swatch"' + swatch + '></span>'
        + '<span class="prize-copy"><span class="prize-level">' + esc(item.level) + '</span><span class="prize-name">' + esc(item.name) + "</span></span>"
        + '<span class="prize-left">剩 ' + Number(item.remaining) + "</span></button>";
    }).join("") + "</div>";
    showCurrentPrize();
  }

  showCurrentPrize();
  syncDrawButton();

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
})();
