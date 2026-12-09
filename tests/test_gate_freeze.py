#!/usr/bin/env python3
"""gate_freeze.py 的守門測試：凍結偵測只在真的停頓 ≥5 秒時才成立；失敗的測試只有和凍結時間重疊才允許重跑；沒重疊就維持失敗。
不開瀏覽器。結束代碼：0 通過、1 失敗。"""
import sys, subprocess, tempfile, os
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import gate_freeze as g

fails, checked = [], 0
def ok(c, m):
    global checked
    checked += 1
    if not c: fails.append(m)

T = g.TICK
normal = [(i * T, 1000 + i * T) for i in range(50)]
ok(g.detect(normal) == [], '正常取樣不該有凍結')
slow = list(normal); slow.append((slow[-1][0] + T + 4.0, slow[-1][1] + T + 4.0))      # 停 4 秒：不算
ok(g.detect(slow) == [], '停 4 秒不該算凍結（門檻 5 秒）')
frz = list(normal); frz.append((frz[-1][0] + T + 20.0, frz[-1][1] + T + 20.0))        # 停 20 秒：算
ev = g.detect(frz)
ok(len(ev) == 1 and 19.5 <= ev[0][2] <= 20.5, f'停 20 秒應偵測到 1 筆，實際 {ev}')
wall = list(normal); wall.append((wall[-1][0] + T, wall[-1][1] + T + 113.0))          # 只有牆上時鐘跳 113 秒（快照恢復）
ok(len(g.detect(wall)) == 1, '牆上時鐘跳 113 秒應算凍結')
e = [(100.0, 140.0, 40.0)]
ok(g.overlaps(e, 120, 130) and g.overlaps(e, 90, 101) and g.overlaps(e, 139, 200), '和凍結重疊的時段應算重疊')
ok(not g.overlaps(e, 0, 99) and not g.overlaps(e, 141, 200), '沒重疊的時段不該算（沒證據就照常判失敗）')
with tempfile.TemporaryDirectory() as d:
    log = os.path.join(d, 'f.log'); open(log, 'w').write('100.0 140.0 40.0\n')
    r1 = subprocess.run([sys.executable, str(Path(g.__file__)), 'overlap', log, '120', '130'], capture_output=True, text=True)
    r2 = subprocess.run([sys.executable, str(Path(g.__file__)), 'overlap', log, '0', '50'], capture_output=True, text=True)
    r3 = subprocess.run([sys.executable, str(Path(g.__file__)), 'overlap', os.path.join(d, 'none.log'), '0', '50'], capture_output=True, text=True)
    ok(r1.returncode == 0 and '停了 40 秒' in r1.stdout, f'重疊時 overlap 應結束代碼 0 並印證據：{r1.returncode} {r1.stdout}')
    ok(r2.returncode == 1, '沒重疊時 overlap 應結束代碼 1')
    ok(r3.returncode == 1, '沒有日誌檔時 overlap 應結束代碼 1（不當作有凍結）')
# run.sh 只能在「有凍結證據」時重跑，而且不可動逾時
sh = (Path(__file__).resolve().parent / 'run.sh').read_text(encoding='utf-8')
ok('gate_freeze.py overlap' in sh, 'run.sh 重跑前要先用 gate_freeze.py overlap 確認有凍結證據')
ok('timeout' not in sh.lower() or 'gate_freeze' in sh, 'run.sh 不該動逾時')
# run.sh 的 run()：拿真正的 run.sh 前段（到第一個 run 之前）搭配假的「第一次失敗、第二次成功」測試實測
with tempfile.TemporaryDirectory() as d:
    (Path(d) / 'tests').mkdir()
    (Path(d) / 'tests' / 'gate_freeze.py').write_text((Path(g.__file__)).read_text(encoding='utf-8'), encoding='utf-8')
    head = sh[:sh.index('\nrun test_search.js')]
    (Path(d) / 'tests' / 'run.sh').write_text(head + f"""
cnt={d}/cnt; echo 0 > $cnt
flaky() {{ n=$(cat $cnt); echo $((n+1)) > $cnt; sleep 1; [ "$n" -ge 1 ]; }}
run A flaky
echo "狀態 $status 次數 $(cat $cnt)"
echo 0 > $cnt; status=0
now=$(date +%s); echo "$((now-1)).0 $((now+60)).0 30.0" >> "$FREEZE_LOG"
run B flaky
echo "狀態 $status 次數 $(cat $cnt)"
""", encoding='utf-8')
    r = subprocess.run(['bash', str(Path(d) / 'tests' / 'run.sh')], capture_output=True, text=True, timeout=60)
    ok('狀態 1 次數 1' in r.stdout, f'沒有凍結證據時，失敗的測試必須維持失敗、不重跑：{r.stdout}')
    ok('狀態 0 次數 2' in r.stdout and '偵測到箱子被凍結' in r.stdout, f'有凍結證據時才重跑一次並印出證據：{r.stdout}')
if fails:
    print(f'失敗 {len(fails)} 項（共 {checked} 項）：')
    for f in fails: print('  ✗', f)
    sys.exit(1)
print(f'gate_freeze 守門測試：{checked} 項全部通過')
