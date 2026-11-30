/* 合唱换气排班前端：原生 JS，无构建依赖。 */
"use strict";

let state = null;          // 服务器上已提交的现用状态
let draft = null;          // 本地编辑中的参数（null 表示无修改）

const $ = (sel) => document.querySelector(sel);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};

async function api(url, method, body) {
  const resp = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await resp.json();
  if (!resp.ok || data.ok === false) {
    const err = new Error(data.error || "请求失败");
    err.infeasible = !!data.infeasible;
    throw err;
  }
  // /api/state 直接返回状态对象，其余接口包在 { ok, state } 里。
  return data.state !== undefined ? data.state : data;
}

function showMessage(text, kind) {
  const box = $("#message");
  box.textContent = text;
  box.className = "message " + kind;
  box.hidden = false;
}
function clearMessage() { $("#message").hidden = true; }

function currentParams() {
  return draft
    ? { beats: draft.beats, singers: draft.singers }
    : {
        beats: state.beats,
        singers: state.singers.map((s) => ({
          name: s.name,
          max_legato: s.max_legato,
          candidates: [...s.candidates],
        })),
      };
}

function markDirty() {
  draft = currentParams();
  $("#btn-discard").hidden = false;
  $("#edit-flag").hidden = false;
  renderCards();
}

function clearDirty() {
  draft = null;
  $("#btn-discard").hidden = true;
  $("#edit-flag").hidden = true;
}

/* ---------------- 排班表 ---------------- */

function renderTable() {
  const headRow = $("#head-row");
  headRow.replaceChildren(el("th", "singer-head", "歌手 \\ 拍"));
  for (let b = 1; b <= state.beats; b++) headRow.appendChild(el("th", null, String(b)));

  const body = $("#schedule-body");
  body.replaceChildren();

  state.singers.forEach((singer, i) => {
    const tr = el("tr");
    const head = el("td", "singer-head");
    head.textContent = `${singer.name}（上限${singer.max_legato}）`;
    tr.appendChild(head);

    const markMap = new Map(singer.marks.map((m) => [m.beat, m.locked]));
    const candSet = new Set(singer.candidates);

    for (let b = 1; b <= state.beats; b++) {
      const td = el("td", "cell");
      const isMark = markMap.has(b);
      if (isMark) {
        td.classList.add("breath");
        td.textContent = "换";
        if (markMap.get(b)) td.classList.add("locked");
        td.title = markMap.get(b)
          ? `第${b}拍换气（已锁定），点击解锁`
          : `第${b}拍换气，点击锁定`;
        td.addEventListener("click", () => toggleLock(i, b, !markMap.get(b)));
      } else {
        if (candSet.has(b)) {
          td.classList.add("candidate");
          td.title = `第${b}拍为可换气候选拍`;
        }
        const run = singer.run_lengths[b - 1];
        td.textContent = run;
        if (run > singer.max_legato) td.classList.add("run-over");
      }
      tr.appendChild(td);
    }
    body.appendChild(tr);
  });

  const summary = el("p", "summary");
  summary.innerHTML =
    `全组换气共 <strong>${state.total_breaths}</strong> 次` +
    `（其中锁定 <strong>${state.locked_count}</strong> 个记号），` +
    `共 ${state.singers.length} 人 · ${state.beats} 拍`;
  const wrap = $(".grid-wrap");
  const old = wrap.querySelector(".summary");
  if (old) old.remove();
  wrap.appendChild(summary);
}

/* ---------------- 歌手参数卡 ---------------- */

function renderCards() {
  const params = currentParams();
  const wrap = $("#singer-cards");
  wrap.replaceChildren();

  params.singers.forEach((singer, i) => {
    const card = el("div", "card");
    const h = el("h3", null, `歌手 ${i + 1}`);
    card.appendChild(h);

    const nameField = el("label", "field");
    nameField.appendChild(el("span", null, "名称"));
    const nameInput = el("input");
    nameInput.type = "text";
    nameInput.value = singer.name;
    nameInput.maxLength = 20;
    nameInput.addEventListener("change", () => {
      singer.name = nameInput.value || singer.name;
      markDirty();
    });
    nameField.appendChild(nameInput);
    card.appendChild(nameField);

    const legatoField = el("label", "field");
    legatoField.appendChild(el("span", null, "连唱上限（拍）"));
    const legatoInput = el("input");
    legatoInput.type = "number";
    legatoInput.min = "1";
    legatoInput.max = String(params.beats);
    legatoInput.value = singer.max_legato;
    legatoInput.addEventListener("change", () => {
      const v = parseInt(legatoInput.value, 10);
      if (Number.isInteger(v) && v >= 1 && v <= params.beats) {
        singer.max_legato = v;
        markDirty();
      } else {
        legatoInput.value = singer.max_legato;
      }
    });
    legatoField.appendChild(legatoInput);
    card.appendChild(legatoField);

    card.appendChild(el("div", null, "可换气的拍（点击切换）"));
    const chips = el("div", "beat-chips");
    const lockedSet = new Set(state.singers[i].locked);
    for (let b = 1; b <= params.beats; b++) {
      const on = singer.candidates.includes(b);
      const isLocked = lockedSet.has(b);
      const chip = el("button", "chip" + (on ? (isLocked ? " locked-on" : " on") : ""), String(b));
      chip.type = "button";
      if (isLocked && on) {
        chip.disabled = true;
        chip.title = "该拍有锁定记号，不能移出候选拍";
      } else {
        chip.addEventListener("click", () => {
          const idx = singer.candidates.indexOf(b);
          if (idx >= 0) singer.candidates.splice(idx, 1);
          else singer.candidates.push(b);
          singer.candidates.sort((x, y) => x - y);
          markDirty();
        });
      }
      chips.appendChild(chip);
    }
    card.appendChild(chips);

    if (lockedSet.size) {
      const note = el("p", "locked-note");
      note.textContent = "锁定换气拍：" + [...lockedSet].sort((a, b) => a - b).join("、") +
        "（重排时必须保留）";
      card.appendChild(note);
    }
    wrap.appendChild(card);
  });
}

function renderAll() {
  renderToolbar();
  renderTable();
  renderCards();
}

function renderToolbar() {
  const params = currentParams();
  const input = $("#beats-input");
  if (document.activeElement !== input) input.value = params.beats;
}

/* ---------------- 动作 ---------------- */

async function toggleLock(singerIdx, beat, locked) {
  clearMessage();
  try {
    state = await api("/api/lock", "PATCH", {
      singer_idx: singerIdx,
      beat,
      locked,
    });
    clearDirty();
    renderAll();
    showMessage(
      locked ? `已锁定：歌手 ${state.singers[singerIdx].name} 第 ${beat} 拍换气`
             : `已解锁第 ${beat} 拍并重新求最优排班`,
      "success"
    );
  } catch (err) {
    showMessage(err.message, "error");
  }
}

async function recompute() {
  if (!draft) {
    showMessage("参数没有修改，现用表已是最优排班。", "info");
    return;
  }
  clearMessage();
  try {
    state = await api("/api/recompute", "POST", draft);
    clearDirty();
    renderAll();
    showMessage("重排完成：已在保留全部锁定记号的前提下求出换气最少的排班。", "success");
  } catch (err) {
    // 无解：后端已回滚，丢弃本地草稿并整体重绘，原表和记号照旧。
    clearDirty();
    renderAll();
    showMessage(
      (err.infeasible ? "无解，已退回改动，原表和锁定记号保持不变：" : "参数有误：") + err.message,
      "error"
    );
  }
}

function discardDraft() {
  clearDirty();
  clearMessage();
  renderAll();
  showMessage("已放弃本地修改。", "info");
}

/* ---------------- 新建乐句对话框 ---------------- */

function openNewPhrase() {
  const dlg = $("#new-phrase-dialog");
  dlg.hidden = false;
  rebuildNewPhraseForm();
}

function rebuildNewPhraseForm() {
  const beats = parseInt($("#np-beats").value, 10) || 12;
  const count = parseInt($("#np-count").value, 10) || 4;
  const box = $("#np-singers");
  box.replaceChildren();
  const names = ["女高", "女低", "男高", "男低"];
  for (let i = 0; i < count; i++) {
    const block = el("div", "np-singer");
    const row = el("div", "row");
    row.appendChild(el("span", null, `歌手 ${i + 1}`));
    const nameInput = el("input");
    nameInput.type = "text";
    nameInput.value = names[i] || `歌手${i + 1}`;
    nameInput.maxLength = 20;
    nameInput.dataset.field = "name";
    row.appendChild(nameInput);

    row.appendChild(el("span", null, "连唱上限"));
    const legato = el("input");
    legato.type = "number";
    legato.min = "1";
    legato.max = String(beats);
    legato.value = String(Math.min(4, beats));
    legato.dataset.field = "legato";
    row.appendChild(legato);
    block.appendChild(row);

    const chips = el("div", "chips");
    for (let b = 1; b <= beats; b++) {
      const chip = el("button", "chip on", String(b));
      chip.type = "button";
      chip.addEventListener("click", () => chip.classList.toggle("on"));
      chips.appendChild(chip);
    }
    block.appendChild(chips);
    box.appendChild(block);
  }
}

async function submitNewPhrase() {
  const beats = parseInt($("#np-beats").value, 10);
  const blocks = [...document.querySelectorAll(".np-singer")];
  const singers = blocks.map((block) => ({
    name: block.querySelector('[data-field="name"]').value,
    max_legato: parseInt(block.querySelector('[data-field="legato"]').value, 10),
    candidates: [...block.querySelectorAll(".chip.on")].map((c) => parseInt(c.textContent, 10)),
  }));
  try {
    state = await api("/api/phrase", "POST", { beats, singers });
    clearDirty();
    $("#new-phrase-dialog").hidden = true;
    clearMessage();
    renderAll();
    showMessage("新乐句已创建并完成首次排班。", "success");
  } catch (err) {
    showMessage((err.infeasible ? "该乐句无解：" : "参数有误：") + err.message, "error");
  }
}

/* ---------------- 启动 ---------------- */

async function boot() {
  state = await api("/api/state", "GET");
  renderAll();

  $("#btn-new").addEventListener("click", openNewPhrase);
  $("#btn-recompute").addEventListener("click", recompute);
  $("#btn-discard").addEventListener("click", discardDraft);
  $("#beats-input").addEventListener("change", () => {
    const v = parseInt($("#beats-input").value, 10);
    if (!Number.isInteger(v) || v < 1 || v > 24) {
      $("#beats-input").value = currentParams().beats;
      showMessage("乐句拍数必须在 1～24 之间。", "error");
      return;
    }
    const params = currentParams();
    params.beats = v;
    // 收窄拍数时，自动剔除超出范围的候选拍；锁定拍超界则交给后端判无解。
    params.singers.forEach((s) => {
      s.candidates = s.candidates.filter((b) => b <= v);
    });
    draft = params;
    markDirty();
    clearMessage();
  });
  $("#np-cancel").addEventListener("click", () => { $("#new-phrase-dialog").hidden = true; });
  $("#np-ok").addEventListener("click", submitNewPhrase);
  $("#np-beats").addEventListener("change", rebuildNewPhraseForm);
  $("#np-count").addEventListener("change", rebuildNewPhraseForm);
}

boot().catch((err) => showMessage("页面初始化失败：" + err.message, "error"));
