#!/usr/bin/env python3
"""關卡用：偵測「整台箱子被凍結」。
背景（2026-12-09 診斷）：箱子偶爾會被主機整台暫停一兩分鐘（dmesg 出現 virtio_balloon「Out of puff」、
「random: crng reseeded due to virtual machine fork」），這時間裡所有程序都不動，瀏覽器的 30 秒逾時照樣到期，
於是某個 page.goto 會因為「箱子沒在跑」而逾時，和網站、測試無關。
做法：關卡開始時背景跑 `gate_freeze.py watch <日誌>`，每 0.2 秒醒一次；醒來發現單調時鐘或牆上時鐘比預期多走 ≥5 秒，
就把這段時間（牆上時鐘的起訖）記到日誌。某一項測試失敗時，run.sh 用 `gate_freeze.py overlap <日誌> <起> <訖>` 問：
這一項執行期間有沒有凍結？有（證據在日誌）才只重跑那一項一次；沒有就照常判失敗。
逾時秒數、門檻一律不動。"""
import sys, time

MIN_GAP = 5.0       # 少於這麼多秒的停頓不算凍結
TICK = 0.2


def detect(samples, min_gap=MIN_GAP):
    """samples：[(單調時鐘秒, 牆上時鐘秒)]，依序。回傳凍結事件 [(起, 訖, 秒)]（起訖是牆上時鐘）。"""
    ev = []
    for (m0, r0), (m1, r1) in zip(samples, samples[1:]):
        gap_m = (m1 - m0) - TICK            # 單調時鐘多走的
        gap_r = (r1 - r0) - TICK            # 牆上時鐘多走的（凍結後時鐘被校正時只有這個會跳）
        g = max(gap_m, gap_r)
        if g >= min_gap: ev.append((r0, r1, round(g, 1)))
    return ev


def overlaps(events, start, end):
    """這一段 [start, end]（牆上時鐘秒）內是否有凍結事件；回傳重疊的事件。"""
    return [e for e in events if e[0] <= end and e[1] >= start]


def read_log(path):
    ev = []
    try:
        for line in open(path, encoding='utf-8'):
            p = line.split()
            if len(p) == 3: ev.append((float(p[0]), float(p[1]), float(p[2])))
    except FileNotFoundError:
        pass
    return ev


def watch(path):
    out = open(path, 'a', buffering=1)
    prev = (time.monotonic(), time.time())
    while True:
        time.sleep(TICK)
        cur = (time.monotonic(), time.time())
        for r0, r1, g in detect([prev, cur]): print(f'{r0:.3f} {r1:.3f} {g}', file=out)
        prev = cur


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd == 'watch': watch(sys.argv[2])
    elif cmd == 'overlap':
        hit = overlaps(read_log(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4]))
        if hit:
            print('；'.join(f'{time.strftime("%H:%M:%S", time.localtime(a))}–{time.strftime("%H:%M:%S", time.localtime(b))} 停了 {g:.0f} 秒' for a, b, g in hit))
            sys.exit(0)
        sys.exit(1)
    else:
        print('用法：gate_freeze.py watch <日誌> | overlap <日誌> <起> <訖>'); sys.exit(2)
