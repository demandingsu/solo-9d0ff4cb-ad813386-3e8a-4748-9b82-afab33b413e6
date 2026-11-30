"""换气排班求解器（精确最优，穷举 + 支配剪枝）。

业务规则
--------
* 乐句共 ``beats`` 拍，n 名歌手（2 <= n <= 4）。
* 歌手 i 在第 b 拍换气，当且仅当 b 属于其候选拍 ``candidates[i]``。
* 换气占一整拍：同一拍最多一名歌手换气（其他人在该拍必须连唱）。
* 每名歌手任意两次换气之间的连唱长度、以及乐句开头到第一次换气、
  最后一次换气到乐句结尾的连唱长度，都不得超过其连唱上限
  ``max_legato[i]``（首尾连唱同样计入上限）。
* 已锁定的换气记号是硬约束，求解结果必须包含；同一拍被两名歌手
  锁定属于无解。

目标：在所有可行排班中，让全组换气总次数最少。

算法
----
逐拍动态规划。状态为每个歌手"自上次换气（或乐句开头）以来已连续
演唱的拍数"。每个拍可选择让某一名候选歌手换气（连唱计数清零），
或无人换气（所有人计数 +1）。每层用 Pareto 支配关系剪枝：若状态 t
换气次数严格更少且各连唱分量都不大于状态 s，则 s 不可能更优，丢弃；
同成本的状态之间互不支配。规模上限 n=4、beats=24，配合剪枝后可
保证得到全局最优解。同分时按确定性的字典序规则打破平局，同一输入
结果稳定可复现。
"""

from __future__ import annotations

from typing import Dict, List, Sequence, Tuple


class InfeasibleError(ValueError):
    """无可行排班（候选拍不足、违反连唱上限或锁定记号无法满足）。"""


State = Tuple[int, ...]


def _validate(
    beats: int,
    max_legato: Sequence[int],
    candidates: Sequence[Sequence[int]],
    locked: Sequence[Sequence[int]],
) -> Tuple[int, List[frozenset[int]], List[frozenset[int]]]:
    n = len(max_legato)
    if not 2 <= n <= 4:
        raise ValueError("歌手人数必须在 2～4 人之间")
    if not 1 <= beats <= 24:
        raise ValueError("乐句拍数必须在 1～24 拍之间")
    if len(candidates) != n or len(locked) != n:
        raise ValueError("连唱上限、候选拍、锁定记号的人数不一致")

    cand_sets: List[frozenset[int]] = []
    lock_sets: List[frozenset[int]] = []
    for i in range(n):
        if not 1 <= int(max_legato[i]) <= beats:
            raise ValueError(f"歌手 {i + 1} 的连唱上限必须在 1～{beats} 之间")
        c = frozenset(int(b) for b in candidates[i])
        l = frozenset(int(b) for b in locked[i])
        if any(not 1 <= b <= beats for b in c | l):
            raise ValueError(f"歌手 {i + 1} 存在拍号超出 1～{beats} 的记号")
        if not l <= c:
            raise ValueError(
                f"歌手 {i + 1} 的锁定换气拍 {sorted(l - c)} 不在候选拍内"
            )
        cand_sets.append(c)
        lock_sets.append(l)

    # 同一拍最多一人换气，锁定记号也不能互相撞拍。
    seen: Dict[int, int] = {}
    for i, locks in enumerate(lock_sets):
        for b in locks:
            if b in seen:
                raise InfeasibleError(
                    f"第 {b} 拍被歌手 {seen[b] + 1} 和歌手 {i + 1} 同时锁定换气"
                )
            seen[b] = i
    return n, cand_sets, lock_sets


def solve(
    beats: int,
    max_legato: Sequence[int],
    candidates: Sequence[Sequence[int]],
    locked: Sequence[Sequence[int]] = (),
) -> List[List[int]]:
    """求全组换气次数最少的排班。

    :returns: ``result[i]`` 为歌手 i 的换气拍（升序），包含全部锁定记号。
    :raises InfeasibleError: 不存在可行排班。
    """
    n, cand_sets, lock_sets = _validate(
        beats, max_legato, candidates,
        list(locked) + [()] * (len(max_legato) - len(locked)),
    )
    limits = tuple(int(x) for x in max_legato)

    # 谁在第 b 拍被强制换气（锁定），-1 表示该拍无锁定。
    forced = [-1] * (beats + 1)
    for i, locks in enumerate(lock_sets):
        for b in locks:
            forced[b] = i

    # layer: 当前拍处理完后的非支配状态 -> (累计换气次数, 上一状态, 选择)
    # choice 为换气的歌手编号，None 表示无人换气。
    init: State = (0,) * n
    layer: Dict[State, Tuple[int, State | None, int | None]] = {
        init: (0, None, None)
    }
    # 保留每一层的父指针用于回溯（单层内的剪枝不会删掉历史层状态）。
    history: List[Dict[State, Tuple[int, State | None, int | None]]] = [layer]

    for beat in range(1, beats + 1):
        lock_owner = forced[beat]
        raw: Dict[State, Tuple[int, State, int | None]] = {}

        for state, (cost, _prev, _choice) in layer.items():
            if lock_owner != -1:
                # 锁定拍：只有被锁定的歌手可以（且必须）换气。
                next_state = list(state)
                next_state[lock_owner] = 0
                ok = True
                for j in range(n):
                    if j == lock_owner:
                        continue
                    if next_state[j] + 1 > limits[j]:
                        ok = False
                        break
                    next_state[j] += 1
                if ok:
                    ns = tuple(next_state)
                    cand = (cost + 1, state, lock_owner)
                    old = raw.get(ns)
                    if old is None or cand[0] < old[0]:
                        raw[ns] = cand
                continue

            # 非锁定拍：枚举换气歌手，最后尝试无人换气。
            breathers = [i for i in range(n) if beat in cand_sets[i]]
            for i in breathers:
                next_state = list(state)
                next_state[i] = 0
                ok = True
                for j in range(n):
                    if j == i:
                        continue
                    if next_state[j] + 1 > limits[j]:
                        ok = False
                        break
                    next_state[j] += 1
                if not ok:
                    continue
                ns = tuple(next_state)
                cand = (cost + 1, state, i)
                old = raw.get(ns)
                if old is None or cand[0] < old[0]:
                    raw[ns] = cand

            # 无人换气：所有人连唱计数 +1，任何人超限则不可行。
            if all(state[j] + 1 <= limits[j] for j in range(n)):
                ns = tuple(state[j] + 1 for j in range(n))
                cand = (cost, state, None)
                old = raw.get(ns)
                if old is None or cand[0] < old[0]:
                    raw[ns] = cand

        if not raw:
            raise InfeasibleError(f"排到第 {beat} 拍时已无可行走法")

        # 支配剪枝（Pareto 前沿）：若已保留状态 t 满足
        #   cost(t) < cost(s) 且 t 各分量 <= s 各分量，
        # 则 t 换气更少、连唱还更短，s 的任何延续都不会优于 t 的对应延续，
        # 丢弃 s。同状态只保留成本最低者（平局保留先到，保证可复现）。
        # 注意不能用 <= 比较成本：同成本下分量更小的状态并不支配分量
        # 更大者（两者换气数相同，可能分别通向不同的最优终局）。
        kept: Dict[State, Tuple[int, State, int | None]] = {}
        for s in sorted(raw):
            cs, ps, ch = raw[s]
            dominated = False
            for t, (ct, _pt, _ch) in kept.items():
                if t == s:
                    continue  # 同状态先到者成本不会更高，靠下面的写入去重
                if ct < cs and all(t[k] <= s[k] for k in range(n)):
                    dominated = True
                    break
            if not dominated and s not in kept:
                kept[s] = (cs, ps, ch)
        layer = kept  # type: ignore[assignment]
        history.append(layer)

    # 取累计换气次数最少的终态，同分取字典序最小状态（确定性）。
    best_state = min(layer, key=lambda s: (layer[s][0], s))
    best_cost = layer[best_state][0]

    # 回溯重建每名歌手的换气拍。
    result: List[List[int]] = [[] for _ in range(n)]
    cur: State | None = best_state
    for beat in range(beats, 0, -1):
        cost, parent, choice = history[beat][cur]  # type: ignore[index]
        if choice is not None:
            result[choice].append(beat)
        cur = parent
    for r in result:
        r.sort()

    total = sum(len(r) for r in result)
    assert total == best_cost
    for i, locks in enumerate(lock_sets):
        assert locks <= frozenset(result[i])
    return result


def explain(
    beats: int,
    max_legato: Sequence[int],
    result: Sequence[Sequence[int]],
) -> List[List[int]]:
    """根据排班回算每名歌手每拍的连唱长度（换气拍记 0），供页面核对。"""
    n = len(result)
    rows: List[List[int]] = []
    for i in range(n):
        marks = set(result[i])
        run = 0
        row: List[int] = []
        for b in range(1, beats + 1):
            if b in marks:
                row.append(0)
                run = 0
            else:
                run += 1
                row.append(run)
        rows.append(row)
    return rows
