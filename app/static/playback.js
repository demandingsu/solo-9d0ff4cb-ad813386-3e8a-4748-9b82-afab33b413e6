/* 换气试听播放引擎（Web Audio，原生 JS，无构建依赖）。
 *
 * 约定
 * ----
 * * 所有歌手的录音都从乐句首拍对齐，在同一个 AudioContext 时刻开始播放。
 * * 「换气试听」模式下，轮到某位歌手换气时，把他那一轨的增益置 0 一整拍；
 *   录音本身不暂停，下一拍自然从录音对应位置继续出声，其他轨照常。
 * * 「原声混音」模式所有轨增益恒为 1。切换听法不重建音源、不改变进度。
 * * 重排成功后调用 applyTable()：当前拍保持原样，从下一拍起按新表调度。
 *
 * 增益全部用 AudioParam.setValueAtTime 按拍边界调度，忙音时也能靠
 * AudioParam.value 读到实际生效的增益，便于自动化自测。
 */
(function (root) {
  "use strict";

  const MODE_ORIGINAL = "original";
  const MODE_BREATH = "breath";

  /** 某歌手在某拍的增益：换气试听模式下命中换气拍为 0，否则 1。 */
  function gainFor(mode, isBreathBeat) {
    return mode === MODE_BREATH && isBreathBeat ? 0 : 1;
  }

  /**
   * 生成从 fromBeat（1 起，含）到 beats 的逐拍增益数组。
   * planGains(6, [2, 5], MODE_BREATH, 1) -> [1, 0, 1, 1, 0, 1]
   */
  function planGains(beats, markBeats, mode, fromBeat) {
    const marks = new Set(markBeats);
    const plan = [];
    for (let b = Math.max(1, fromBeat | 0); b <= beats; b++) {
      plan.push(gainFor(mode, marks.has(b)));
    }
    return plan;
  }

  /**
   * 0 起的当前拍序号：尚未到首拍返回 -1，已过末拍返回 beats。
   */
  function beatIndexAt(elapsed, beatDur, beats) {
    if (elapsed < 0) return -1;
    return Math.min(beats, Math.floor(elapsed / beatDur));
  }

  class PlaybackEngine {
    constructor() {
      this.ctx = null;
      this.buffers = [];       // 每名歌手的 AudioBuffer
      this.bufferMeta = [];    // 每名歌手 { name, duration }
      this.tracks = [];        // 本次播放的 { gain, source }
      this.master = null;
      this.playing = false;
      this.phase = "idle";     // idle | countin | playing | ended
      this.beats = 0;
      this.bpm = 60;
      this.beatDur = 1;
      this.t0 = 0;
      this.marks = [];         // 实际用于播放的换气表（重排后从下一拍起更新）
      this.mode = MODE_BREATH;
      this.lastAppliedFromBeat = null;
    }

    ensureContext() {
      if (!this.ctx) {
        const Ctor = root.AudioContext || root.webkitAudioContext;
        if (!Ctor) throw new Error("当前浏览器不支持 Web Audio");
        this.ctx = new Ctor();
      }
      return this.ctx;
    }

    /** 解码一段 WAV/音频字节，返回 AudioBuffer。 */
    async decode(arrayBuffer) {
      const ctx = this.ensureContext();
      // 拷贝一份：部分浏览器会「接管」传入的 ArrayBuffer。
      return await ctx.decodeAudioData(arrayBuffer.slice(0));
    }

    setBuffer(index, buffer, name) {
      this.buffers[index] = buffer;
      this.bufferMeta[index] = {
        name: name || `录音 ${index + 1}`,
        duration: buffer && typeof buffer.duration === "number" ? buffer.duration : 0,
      };
    }

    clearBuffers() {
      this.buffers = [];
      this.bufferMeta = [];
    }

    /** 记录新换气表：未播放时只保存；播放中从下一拍起生效。 */
    applyTable(marks) {
      this.marks = marks.map((m) => m.map(Number));
      if (!this.playing) {
        this.lastAppliedFromBeat = null;
        return { appliedFromBeat: null };
      }
      const ctx = this.ctx;
      const now = ctx.currentTime;
      if (now < this.t0) {
        this._scheduleAll(this.t0);
        this.lastAppliedFromBeat = 1;
        return { appliedFromBeat: 1 };
      }
      const idx = Math.floor((now - this.t0) / this.beatDur); // 当前拍（0 起）
      const nextIdx = idx + 1;
      if (nextIdx >= this.beats) {
        this.lastAppliedFromBeat = null;
        return { appliedFromBeat: null };
      }
      const when = this.t0 + nextIdx * this.beatDur;
      this.tracks.forEach((track, i) => {
        const plan = planGains(this.beats, this.marks[i], this.mode, nextIdx + 1);
        this._replaceSchedule(track.gain.gain, when, plan, when);
      });
      this.lastAppliedFromBeat = nextIdx + 1;
      return { appliedFromBeat: nextIdx + 1 };
    }

    /** 切换听法：立即生效，进度不变。 */
    setMode(mode) {
      if (mode !== MODE_ORIGINAL && mode !== MODE_BREATH) return;
      if (mode === this.mode) return;
      this.mode = mode;
      if (!this.playing) return;
      const ctx = this.ctx;
      const now = ctx.currentTime;
      if (now < this.t0) {
        this._scheduleAll(this.t0);
        return;
      }
      const idx = Math.floor((now - this.t0) / this.beatDur);
      if (idx >= this.beats) return;
      const at = now + 0.005;
      this.tracks.forEach((track, i) => {
        // 当前拍立即按新模式取值（切到原声就是立刻出声），后续拍再走边界调度。
        const plan = planGains(this.beats, this.marks[i], mode, idx + 1);
        this._replaceSchedule(track.gain.gain, at, plan, this.t0 + idx * this.beatDur);
      });
    }

    async start({ beats, bpm, marks, mode }) {
      this.stop();
      if (!(beats >= 1)) throw new Error("拍数无效");
      if (!(bpm >= 1)) throw new Error("速度无效");
      const ctx = this.ensureContext();
      if (ctx.state !== "running" && typeof ctx.resume === "function") {
        await ctx.resume();
      }
      for (let i = 0; i < marks.length; i++) {
        if (!this.buffers[i]) throw new Error(`歌手 ${i + 1} 还没有录音`);
      }
      this.beats = beats;
      this.bpm = bpm;
      this.beatDur = 60 / bpm;
      this.mode = mode === MODE_ORIGINAL ? MODE_ORIGINAL : MODE_BREATH;
      this.marks = marks.map((m) => m.map(Number));
      this.lastAppliedFromBeat = null;

      this.master = ctx.createGain();
      this.master.gain.setValueAtTime(0.9, ctx.currentTime);
      this.master.connect(ctx.destination);

      const t0 = ctx.currentTime + 0.15;
      this.t0 = t0;
      this.tracks = [];
      for (let i = 0; i < this.marks.length; i++) {
        const gain = ctx.createGain();
        const plan = planGains(beats, this.marks[i], this.mode, 1);
        gain.gain.setValueAtTime(plan[0], t0);
        for (let k = 1; k < plan.length; k++) {
          if (plan[k] !== plan[k - 1]) {
            gain.gain.setValueAtTime(plan[k], t0 + k * this.beatDur);
          }
        }
        gain.connect(this.master);

        const source = ctx.createBufferSource();
        source.buffer = this.buffers[i];
        source.connect(gain);
        source.start(t0);
        source.stop(t0 + beats * this.beatDur + 0.02);
        this.tracks.push({ gain, source });
      }
      this.playing = true;
      this.phase = "countin";
    }

    /** 停止并释放本次播放的节点（录音缓冲区保留）。 */
    stop() {
      for (const track of this.tracks) {
        try { track.source.stop(); } catch (err) { /* 已停止 */ }
        try { track.source.disconnect(); } catch (err) { /* ignore */ }
        try { track.gain.disconnect(); } catch (err) { /* ignore */ }
      }
      this.tracks = [];
      if (this.master) {
        try { this.master.disconnect(); } catch (err) { /* ignore */ }
        this.master = null;
      }
      this.playing = false;
      this.phase = "idle";
    }

    /** 正常播完：停掉节点，但保留「播放结束」状态。 */
    finish() {
      this.stop();
      this.phase = "ended";
    }

    position() {
      if (!this.playing) {
        return {
          phase: this.phase === "ended" ? "ended" : "idle",
          beat: 0,
          elapsed: 0,
          progress: 0,
        };
      }
      const elapsed = this.ctx.currentTime - this.t0;
      const duration = this.beats * this.beatDur;
      if (elapsed < 0) {
        return { phase: "countin", beat: 0, elapsed, progress: 0 };
      }
      if (elapsed >= duration) {
        return { phase: "ended", beat: this.beats, elapsed, progress: 1 };
      }
      const idx = beatIndexAt(elapsed, this.beatDur, this.beats); // 0 起
      return {
        phase: "playing",
        beat: idx + 1,
        elapsed,
        progress: elapsed / duration,
      };
    }

    /** 自测探针：读出当前真实增益、进度与正在使用的换气表。 */
    probe() {
      if (!this.ctx) {
        return { context: "none", playing: false, phase: this.phase, mode: this.mode };
      }
      const pos = this.position();
      return {
        contextState: this.ctx.state,
        playing: this.playing,
        phase: pos.phase,
        beat: pos.beat,
        elapsed: +(this.ctx.currentTime - this.t0).toFixed(4),
        beatDur: this.beatDur,
        beats: this.beats,
        bpm: this.bpm,
        mode: this.mode,
        t0: +this.t0.toFixed(4),
        now: +this.ctx.currentTime.toFixed(4),
        currentTime: +this.ctx.currentTime.toFixed(4),
        gains: this.tracks.map((t) => +t.gain.gain.value.toFixed(3)),
        marks: this.marks.map((m) => m.slice()),
        buffers: this.bufferMeta.map((m) => (m ? m.duration : null)),
        bufferFiles: this.bufferMeta.map((m) => (m ? m.name : null)),
        lastAppliedFromBeat: this.lastAppliedFromBeat,
      };
    }

    /** 从首拍起整段重排某次播放的增益（开启播放前 / 未到首拍时切听法）。 */
    _scheduleAll(t0) {
      this.tracks.forEach((track, i) => {
        const plan = planGains(this.beats, this.marks[i], this.mode, 1);
        track.gain.gain.cancelScheduledValues(0);
        track.gain.gain.setValueAtTime(plan[0], t0);
        for (let k = 1; k < plan.length; k++) {
          if (plan[k] !== plan[k - 1]) {
            track.gain.gain.setValueAtTime(plan[k], t0 + k * this.beatDur);
          }
        }
      });
    }

    /**
     * 从 when 起替换增益调度：when 处取 plan[0]，之后 plan[k] 落在
     * when + k*beatDur。when 之前已经生效的部分保持不动。
     */
    _replaceSchedule(param, when, plan, firstBeatStart) {
      if (typeof param.cancelScheduledValues === "function") {
        param.cancelScheduledValues(when);
      }
      if (!plan.length) return;
      param.setValueAtTime(plan[0], when);
      for (let k = 1; k < plan.length; k++) {
        if (plan[k] !== plan[k - 1]) {
          param.setValueAtTime(plan[k], firstBeatStart + k * this.beatDur);
        }
      }
    }
  }

  const api = {
    PlaybackEngine,
    planGains,
    gainFor,
    beatIndexAt,
    MODE_ORIGINAL,
    MODE_BREATH,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.BreathPlayback = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
