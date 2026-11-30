"""求解器单元测试：验证最优性、首尾连唱、锁定约束与无解回退。"""

import itertools

import pytest

from app.solver import InfeasibleError, explain, solve


def is_feasible(beats, max_legato, candidates, result):
    """独立校验排班是否满足全部硬约束。"""
    n = len(max_legato)
    # 同拍最多一人换气
    all_marks = [(b, i) for i, marks in enumerate(result) for b in marks]
    beats_used = [b for b, _ in all_marks]
    if len(beats_used) != len(set(beats_used)):
        return False
    for i, marks in enumerate(result):
        if not set(marks) <= set(candidates[i]):
            return False
        # 开头连唱 = 第一次换气拍 - 1；中间 = 相邻换气拍差 - 1；
        # 结尾连唱 = beats - 最后一次换气拍。
        boundaries = [0] + marks + [beats + 1]
        for a, b in zip(boundaries, boundaries[1:]):
            if b - a - 1 > max_legato[i]:
                return False
    return True


def brute_force_optimum(beats, max_legato, candidates, locked=()):
    """小规模下暴力枚举所有走法，返回最小换气总数；无解返回 None。"""
    n = len(max_legato)
    locked = list(locked) + [[] for _ in range(n - len(locked))]
    locked_sets = [set(x) for x in locked]
    best = None

    def rec(beat, state, chosen, cost):
        nonlocal best
        if best is not None and cost >= best:
            return
        if beat == beats + 1:
            best = cost
            return
        lock_owner = next(
            (i for i in range(n) if beat in locked_sets[i]), None
        )
        options = []
        if lock_owner is not None:
            options = [lock_owner]
        else:
            options = [i for i in range(n) if beat in candidates[i]] + [None]
        for choice in options:
            nxt = list(state)
            ok = True
            if choice is None:
                for j in range(n):
                    if nxt[j] + 1 > max_legato[j]:
                        ok = False
                        break
                if not ok:
                    continue
                rec(beat + 1, tuple(x + 1 for x in nxt), chosen, cost)
            else:
                nxt[choice] = 0
                for j in range(n):
                    if j == choice:
                        continue
                    if nxt[j] + 1 > max_legato[j]:
                        ok = False
                        break
                    nxt[j] += 1
                if not ok:
                    continue
                chosen[choice].append(beat)
                rec(beat + 1, tuple(nxt), chosen, cost + 1)
                chosen[choice].pop()

    rec(1, (0,) * n, [[] for _ in range(n)], 0)
    return best


def test_basic_optimal_and_feasible():
    beats = 12
    max_legato = [4, 4, 4, 4]
    candidates = [
        [2, 4, 6, 8, 10, 12],
        [3, 5, 7, 9, 11, 12],
        [2, 3, 6, 7, 10, 11],
        [3, 4, 7, 9, 11, 12],
    ]
    result = solve(beats, max_legato, candidates)
    assert is_feasible(beats, max_legato, candidates, result)
    assert sum(len(r) for r in result) == brute_force_optimum(
        beats, max_legato, candidates
    )


def test_head_and_tail_runs_count_toward_limit():
    # 上限 3、共 8 拍：开头最多唱 3 拍，结尾同样；每人至少 2 次换气。
    beats = 8
    max_legato = [3, 3]
    candidates = [[2, 3, 4, 6, 7], [3, 4, 5, 6, 7]]
    result = solve(beats, max_legato, candidates)
    assert is_feasible(beats, max_legato, candidates, result)
    assert all(len(r) >= 2 for r in result)
    assert sum(len(r) for r in result) == brute_force_optimum(
        beats, max_legato, candidates
    )


def test_no_candidate_in_time_is_infeasible():
    # 上限 2、6 拍，候选拍都太晚（第 5 拍前无人能换气）。
    with pytest.raises(InfeasibleError):
        solve(6, [2, 2], [[5, 6], [5, 6]])


def test_one_breath_per_beat_never_violated():
    beats = 10
    max_legato = [2, 2, 2]
    candidates = [list(range(1, 11))] * 3
    result = solve(beats, max_legato, candidates)
    used = [b for marks in result for b in marks]
    assert len(used) == len(set(used))
    assert is_feasible(beats, max_legato, candidates, result)


def test_locked_marks_are_kept():
    beats = 12
    max_legato = [4, 4, 4, 4]
    candidates = [
        [2, 4, 6, 8, 10, 12],
        [3, 5, 7, 9, 11, 12],
        [2, 3, 6, 7, 10, 11],
        [3, 4, 7, 9, 11, 12],
    ]
    locked = [[8], [], [11], []]
    result = solve(beats, max_legato, candidates, locked)
    assert 8 in result[0]
    assert 11 in result[2]
    assert is_feasible(beats, max_legato, candidates, result)
    assert sum(len(r) for r in result) == brute_force_optimum(
        beats, max_legato, candidates, locked
    )


def test_conflicting_locks_are_infeasible():
    with pytest.raises(InfeasibleError):
        solve(8, [3, 3], [[2, 4, 6], [2, 4, 6]], locked=[[4], [4]])


def test_lock_outside_candidates_rejected():
    with pytest.raises(ValueError):
        solve(8, [3, 3], [[2, 4], [2, 4]], locked=[[5], []])


def test_infeasible_lock_combination():
    # 两人上限都是 2，锁定歌手 0 在第 2 拍换气；歌手 1 的候选只剩
    # 第 2、3 拍，第 2 拍被占用，第 3 拍换气后第 4~6 拍连唱 3 拍超限。
    with pytest.raises(InfeasibleError):
        solve(
            6,
            [2, 2],
            [[2, 3, 5], [2, 3, 5]],
            locked=[[2], []],
        )


def test_deterministic_same_input_same_output():
    beats = 16
    max_legato = [3, 4, 3]
    candidates = [list(range(2, 16, 2)), list(range(1, 16)), list(range(3, 16, 3))]
    first = solve(beats, max_legato, candidates)
    for _ in range(3):
        assert solve(beats, max_legato, candidates) == first


def test_explain_run_lengths():
    beats = 6
    result = [[3], [5]]
    rows = explain(beats, [3, 3], result)
    assert rows[0] == [1, 2, 0, 1, 2, 3]
    assert rows[1] == [1, 2, 3, 4, 0, 1]


def test_max_size_24_beats_runs_and_matches_bruteforce_on_small_case():
    # 24 拍上限场景可正常求解且可行。
    beats = 24
    max_legato = [6, 6, 6, 6]
    candidates = [list(range(2, 24))] * 4
    result = solve(beats, max_legato, candidates)
    assert is_feasible(beats, max_legato, candidates, result)
    assert sum(len(r) for r in result) <= beats  # 显然的上界

    # 小场景穷举对照：随机风格的若干参数组合。
    for beats, lim in itertools.product(range(4, 9), [2, 3]):
        cands = [list(range(1, beats + 1)), list(range(1, beats + 1))]
        result = solve(beats, [lim, lim], cands)
        bf = brute_force_optimum(beats, [lim, lim], cands)
        assert sum(len(r) for r in result) == bf
        assert is_feasible(beats, [lim, lim], cands, result)


def test_validation_errors():
    with pytest.raises(ValueError):
        solve(25, [3, 3], [[1], [1]])
    with pytest.raises(ValueError):
        solve(8, [3], [[1]])
    with pytest.raises(ValueError):
        solve(8, [9, 3], [[1], [1]])
