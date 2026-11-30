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

function markDirty(nextParams) {
  // 卡片里的修改发生在本次渲染的 params 副本上；必须把它收编为草稿，
  // 否则重新从 state 推导会把刚改的值丢掉。
  draft = nextParams || currentParams();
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

  // 重绘后补回当前拍的黄框（试听中重排会触发整表重绘）。
  clearPlayhead();
  if (listen.playingBeat != null) markPlayhead(listen.playingBeat);
}

/* ---------------- 歌手参数卡 ---------------- */

// 重绘卡片时，移除正在失焦的输入框可能同步触发另一次 change -> markDirty
// -> 再进 renderCards，嵌套更换子节点会让浏览器抛 NotFoundError。
// 因此内层请求只做标记，由外层循环补一次重绘。
let cardsRendering = false;
let cardsPending = false;

function renderCards() {
  if (cardsRendering) {
    cardsPending = true;
    return;
  }
  cardsRendering = true;
  try {
    do {
      cardsPending = false;
      renderCardsOnce();
    } while (cardsPending);
  } finally {
    cardsRendering = false;
  }
}

function renderCardsOnce() {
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
      markDirty(params);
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
        markDirty(params);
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
          markDirty(params);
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
  renderRecordings();
  renderScheduleLock();
  renderListenStatus();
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
    const newState = await api("/api/lock", "PATCH", {
      singer_idx: singerIdx,
      beat,
      locked,
    });
    applyRecomputedState(newState);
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
    const newState = await api("/api/recompute", "POST", {
      beats: draft.beats,
      singers: draft.singers,
    });
    applyRecomputedState(newState);
    const applied = listen.lastAppliedFromBeat
      ? `播放中：新表从第 ${listen.lastAppliedFromBeat} 拍起生效。`
      : "";
    showMessage(
      "重排完成：已在保留全部锁定记号的前提下求出换气最少的排班。" + applied,
      "success"
    );
  } catch (err) {
    // 无解：后端已回滚，丢弃本地草稿并整体重绘，原表和记号照旧。
    clearDirty();
    renderAll();
    const playing = listen.engine && listen.engine.playing;
    showMessage(
      (err.infeasible ? "无解，已退回改动，原表和锁定记号保持不变：" : "参数有误：") +
        err.message +
        (playing ? "（试听继续按原表播放）" : ""),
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

/* ---------------- 换气试听 ---------------- */

// 试听期固定：歌手、录音、总拍数、速度；候选拍与连唱上限仍可改并重排。
const listen = {
  engine: null,
  mode: "breath",
  starting: false,     // start() 为异步，期间 UI 先进入试听态
  ending: false,       // 歌曲播完、尚未收尾
  ticker: null,
  recordings: [],      // 每名歌手：{ fileName, error }
  lastAppliedFromBeat: null,
  playingBeat: null,
};

function engine() {
  if (!listen.engine) listen.engine = new window.BreathPlayback.PlaybackEngine();
  return listen.engine;
}

/** 录音/拍数/速度在试听期间固定，仅候选拍与连唱上限可改。 */
function fixedParamsLocked() {
  return !!(listen.starting || (listen.engine && listen.engine.playing));
}

function fmtDuration(sec) {
  return sec.toFixed(2) + " 秒";
}

/** 当前播放应使用的换气表（与 state.singers 对齐）。 */
function currentMarks() {
  return state.singers.map((s) => s.marks.map((m) => m.beat));
}

function setMode(mode) {
  listen.mode = mode === "original" ? "original" : "breath";
  document.querySelectorAll(".mode-switch button").forEach((btn) => {
    btn.classList.toggle("on", btn.dataset.mode === listen.mode);
  });
  if (listen.engine && listen.engine.playing) {
    listen.engine.setMode(listen.mode);
  }
  renderListenStatus();
}

function renderRecordings() {
  const wrap = $("#recording-list");
  const locked = fixedParamsLocked();
  // 重绘会换掉 file 输入，正在编辑（未提交）的文件选择不能丢。
  const pendingFiles = new Map();
  wrap.querySelectorAll("input[type=file]").forEach((input) => {
    const idx = input.dataset.singer;
    if (idx === undefined) return;
    const picked = input.files && input.files[0];
    const rec = listen.recordings[idx];
    if (picked && !(rec && rec.fileName === picked.name)) pendingFiles.set(idx, picked);
  });
  wrap.replaceChildren();
  state.singers.forEach((singer, i) => {
    const row = el("div", "rec-row");
    row.appendChild(el("div", "rec-name", singer.name));
    const input = el("input");
    input.type = "file";
    input.accept = "audio/wav,audio/wave,audio/x-wav,.wav";
    input.disabled = locked;
    input.dataset.singer = String(i);
    input.addEventListener("change", () => loadRecording(i, input.files[0]));
    row.appendChild(input);

    const pending = pendingFiles.get(String(i));
    if (pending) {
      try {
        const dt = new DataTransfer();
        dt.items.add(pending);
        input.files = dt.files;
      } catch (err) { /* 个别浏览器不允许程序回填 file 列表 */ }
    }

    const rec = listen.recordings[i] || {};
    const note = el("div", "rec-note");
    if (rec.error) {
      note.classList.add("missing");
      note.textContent = rec.error;
    } else if (rec.pending) {
      note.textContent = `正在解码 ${rec.pending}…`;
    } else if (rec.fileName) {
      note.classList.add("ready");
      note.textContent = `${rec.fileName} · ${fmtDuration(rec.duration)}`;
    } else {
      note.classList.add("missing");
      note.textContent = "未选择录音";
    }
    row.appendChild(note);
    wrap.appendChild(row);
  });
}

async function loadRecording(index, file) {
  if (!file) return;
  listen.recordings[index] = { pending: file.name };
  renderRecordings();
  try {
    const data = await file.arrayBuffer();
    const buffer = await engine().decode(data);
    engine().setBuffer(index, buffer, file.name);
    listen.recordings[index] = {
      fileName: file.name,
      duration: buffer.duration,
    };
    renderRecordings();
    renderListenStatus();
  } catch (err) {
    listen.recordings[index] = {
      fileName: file.name,
      error: `无法解码「${file.name}」，请选择 WAV 文件`,
    };
    // 清掉该轨旧录音，避免误以为已就绪。
    const eng = engine();
    eng.buffers[index] = null;
    eng.bufferMeta[index] = null;
    renderRecordings();
    renderListenStatus();
  }
}

function missingRecordings() {
  return state.singers
    .map((s, i) => (!listen.engine || !listen.engine.buffers[i] ? s.name : null))
    .filter(Boolean);
}

function beatDuration() {
  const bpm = parseInt($("#bpm-input").value, 10);
  const safeBpm = Number.isInteger(bpm) && bpm >= 1 ? bpm : 60;
  return {
    bpm: safeBpm,
    beatDur: 60 / safeBpm,
  };
}

function recordingTooShort() {
  const { beatDur } = beatDuration();
  const need = state.beats * beatDur;
  const short = [];
  state.singers.forEach((s, i) => {
    const meta = listen.engine && listen.engine.bufferMeta[i];
    if (meta && meta.duration + 1e-6 < need) {
      short.push(`${s.name}（${fmtDuration(meta.duration)} < ${fmtDuration(need)}）`);
    }
  });
  return { need, short };
}

async function startListening() {
  clearMessage();
  const decoding = listen.recordings
    .map((rec, i) => (rec && rec.pending ? state.singers[i].name : null))
    .filter(Boolean);
  if (decoding.length) {
    showMessage("录音还在解码，请稍候再开始播放：" + decoding.join("、"), "info");
    return;
  }
  const missing = missingRecordings();
  if (missing.length) {
    showMessage("请先为每位歌手选择本地 WAV：" + missing.join("、"), "error");
    return;
  }
  const { bpm } = beatDuration();
  if (!Number.isInteger(bpm) || bpm < 20 || bpm > 240) {
    showMessage("每分钟拍数必须是 20～240 的整数。", "error");
    return;
  }
  const { short } = recordingTooShort();
  if (short.length) {
    showMessage(
      `录音长度不够唱完整句，请换更长的录音：${short.join("；")}`, "error"
    );
    return;
  }
  listen.starting = true;
  listen.ending = false;
  listen.lastAppliedFromBeat = null;
  listen.playingBeat = null;
  $("#btn-listen-start").hidden = true;
  $("#btn-listen-stop").hidden = false;
  renderAll();

  try {
    await engine().start({
      beats: state.beats,
      bpm,
      marks: currentMarks(),
      mode: listen.mode,
    });
  } catch (err) {
    listen.starting = false;
    finishListenUI();
    renderAll();
    showMessage("无法开始播放：" + (err && err.message ? err.message : err), "error");
    return;
  }
  listen.starting = false;
  startTicker();
}

function stopListening() {
  if (listen.engine) listen.engine.stop();
  listen.ending = false;
  finishListenUI();
  renderAll();
}

/** 播完 / 停止后恢复编辑入口。 */
function finishListenUI() {
  if (listen.ticker) {
    clearInterval(listen.ticker);
    listen.ticker = null;
  }
  listen.lastAppliedFromBeat = null;
  listen.playingBeat = null;
  $("#btn-listen-start").hidden = false;
  $("#btn-listen-stop").hidden = true;
  const bar = $("#listen-progress");
  if (bar && !(listen.engine && listen.engine.playing)) bar.style.width = "0%";
  renderScheduleLock();
  clearPlayhead();
  renderListenStatus();
}

function startTicker() {
  if (listen.ticker) clearInterval(listen.ticker);
  listen.ticker = setInterval(() => {
    if (!listen.engine) return;
    const pos = listen.engine.position();
    if (pos.phase === "ended" && !listen.ending) {
      listen.ending = true;
      listen.engine.finish();
      finishListenUI();
      renderAll();
      return;
    }
    if (listen.ending) return;
    const beat = pos.phase === "playing" ? pos.beat : null;
    if (beat !== listen.playingBeat) {
      listen.playingBeat = beat;
      if (beat != null) markPlayhead(beat);
      else clearPlayhead();
    }
    renderListenStatus();
  }, 100);
}

function renderScheduleLock() {
  const fixed = fixedParamsLocked();
  // 试听中固定歌手（名称）、录音、拍数与速度；候选拍、连唱上限仍可改并重排。
  document.querySelectorAll("#singer-cards input").forEach((input) => {
    input.disabled = false;
  });
  document.querySelectorAll("#singer-cards input[type=text]").forEach((input) => {
    input.disabled = fixed;
  });
  $("#beats-input").disabled = fixed;
  $("#btn-new").disabled = fixed;
  $("#bpm-input").disabled = fixed;
  $("#listen-lock-note").hidden = !fixed;
}

function renderListenStatus() {
  const status = $("#listen-status");
  const hint = $("#listen-hint");
  status.replaceChildren();
  const { beatDur } = beatDuration();
  const modeText = listen.mode === "original" ? "原声混音" : "换气试听";
  const eng = listen.engine;
  if (!eng || (!eng.playing && !listen.starting)) {
    status.textContent = "选好录音后点「开始播放」。";
    hint.hidden = true;
    return;
  }
  const pos = eng.playing ? eng.position() : { phase: "starting", beat: 0, progress: 0 };
  let phaseText;
  if (listen.starting || pos.phase === "countin") {
    phaseText = "即将从首拍开始…";
  } else {
    phaseText = `第 ${pos.beat} / ${eng.beats} 拍`;
  }
  status.appendChild(el("span", null,
    `正在以「${modeText}」播放 · ${phaseText} · ${eng.bpm} BPM（每拍 ${fmtDuration(beatDur)}）`));
  if (listen.lastAppliedFromBeat) {
    status.appendChild(el("span", "applied",
      ` · 新排班表已从第 ${listen.lastAppliedFromBeat} 拍起生效`));
  }
  if (eng.playing) {
    $("#listen-progress").style.width = Math.round(pos.progress * 100) + "%";
  }

  // 提示：当前拍谁该静音（换气试听）/谁在换气。
  const beat = pos.phase === "playing" ? pos.beat : null;
  const breathers = [];
  if (beat != null) {
    eng.marks.forEach((marks, i) => {
      if (marks.includes(beat)) breathers.push(state.singers[i].name);
    });
  }
  if (breathers.length) {
    const text = listen.mode === "breath"
      ? `第 ${beat} 拍：${breathers.join("、")}换气，这一轨静音一拍（下一拍从录音对应位置接着播）。`
      : `第 ${beat} 拍：${breathers.join("、")}在原声录音里换气（原声混音不静音）。`;
    hint.textContent = text;
    hint.hidden = false;
  } else {
    hint.hidden = true;
  }
}

let lastPlayheadBeat = null;
function markPlayhead(beat) {
  if (lastPlayheadBeat === beat) return;
  clearPlayhead();
  lastPlayheadBeat = beat;
  if (beat < 1 || beat > state.beats) return;
  document.querySelectorAll("#schedule-body tr").forEach((tr) => {
    const tds = tr.querySelectorAll("td.cell");
    if (tds[beat - 1]) tds[beat - 1].classList.add("playhead");
  });
}
function clearPlayhead() {
  lastPlayheadBeat = null;
  document.querySelectorAll("#schedule-body td.playhead").forEach((td) => {
    td.classList.remove("playhead");
  });
}

/** 服务器重排成功：播放中则从下一拍起换新表；否则下次播放自然用新表。 */
function applyRecomputedState(newState) {
  state = newState;
  clearDirty();
  if (listen.engine && listen.engine.playing) {
    // 歌手固定不变，新表按歌手序号对齐，从下一拍起生效。
    const res = listen.engine.applyTable(currentMarks());
    listen.lastAppliedFromBeat = res.appliedFromBeat;
  }
  renderAll();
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
    const newState = await api("/api/phrase", "POST", { beats, singers });
    state = newState;
    clearDirty();
    // 新乐句 = 新歌手名单，旧录音一律作废。
    if (listen.engine) {
      listen.engine.stop();
      listen.engine.clearBuffers();
    }
    listen.recordings = [];
    listen.lastAppliedFromBeat = null;
    listen.playingBeat = null;
    listen.ending = false;
    $("#new-phrase-dialog").hidden = true;
    clearMessage();
    renderAll();
    showMessage("新乐句已创建并完成首次排班。请重新为每位歌手选择录音。", "success");
  } catch (err) {
    showMessage((err.infeasible ? "该乐句无解：" : "参数有误：") + err.message, "error");
  }
}

/* ---------------- 启动 ---------------- */

async function boot() {
  state = await api("/api/state", "GET");

  $("#btn-new").addEventListener("click", openNewPhrase);
  $("#btn-recompute").addEventListener("click", recompute);
  $("#btn-discard").addEventListener("click", discardDraft);
  $("#btn-listen-start").addEventListener("click", startListening);
  $("#btn-listen-stop").addEventListener("click", stopListening);
  document.querySelectorAll(".mode-switch button").forEach((btn) => {
    btn.addEventListener("click", () => setMode(btn.dataset.mode));
  });
  $("#bpm-input").addEventListener("change", () => {
    const v = parseInt($("#bpm-input").value, 10);
    if (Number.isInteger(v) && v >= 20 && v <= 240) {
      renderListenStatus();
    } else {
      $("#bpm-input").value = "60";
      showMessage("每分钟拍数必须是 20～240 的整数。", "error");
    }
  });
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

  renderAll();
  // 自测探针（与页面交互无关）；浏览器控制台也可直接查看播放实况。
  window.__breathe = {
    get state() { return state; },
    get draft() { return draft; },
    get listen() { return listen; },
    engine: () => listen.engine,
    probe: () => (listen.engine ? listen.engine.probe() : null),
    setMode,
    startListening,
    stopListening,
    recompute,
  };
}

boot().catch((err) => showMessage("页面初始化失败：" + err.message, "error"));
