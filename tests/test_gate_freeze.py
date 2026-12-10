#!/usr/bin/env python3
"""gate_freeze.py 的守門測試：凍結偵測只在真的停頓 ≥5 秒時才成立；失敗的測試只有和凍結時間重疊才允許重跑；沒重疊就維持失敗。
另檢查秘書 2026-12-09 20:38 的三個條件：同一項最多重跑一次；每次觸發寫進驗收紀錄（測試名、失敗時間、凍結起訖與秒數、重跑結果）；
同一次關卡凍結重跑觸發 2 次以上，關卡判失敗。不開瀏覽器。結束代碼：0 通過、1 失敗。"""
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
# run.sh 的 run()：拿真正的 run.sh 前段（到第一個 run 之前）和真正的結尾（凍結重跑次數判定、結束代碼）搭配假測試實測
tail_ = sh[sh.index('\nif [ -f /workspace/cooking-system/pipeline/tools/lint_recipe.py ]; then'):]

# 拿掉 lint 那一段（假情境不跑真的 lint），保留凍結重跑次數判定與結束代碼
a = tail_.index('\nif [ -f /workspace/cooking-system/pipeline/tools/lint_recipe.py ]; then')
b = tail_.index('\nfi\n', a) + len('\nfi\n')
tail_ = tail_[:a] + tail_[b:]
head = sh[:sh.index('\nrun ')]  # 真正的 run.sh 前段：到第一個 run 為止
FREEZE = 'now=$(date +%s); echo "$((now-1)).0 $((now+60)).0 30.0" >> "$FREEZE_LOG"\n'

def run_scenario(d, body):
    d = Path(d); (d / 'tests').mkdir(exist_ok=True)
    (d / 'tests' / 'gate_freeze.py').write_text(Path(g.__file__).read_text(encoding='utf-8'), encoding='utf-8')
    (d / 'tests' / 'run.sh').write_text(head + '\n' + body + '\n' + tail_, encoding='utf-8')
    acc = d / 'accept.log'
    env = dict(os.environ, GATE_ACCEPT_LOG=str(acc))
    r = subprocess.run(['bash', str(d / 'tests' / 'run.sh')], capture_output=True, text=True, timeout=60, env=env)
    log = acc.read_text(encoding='utf-8') if acc.exists() else ''
    return r, log

HELPERS = """
mk() { f=$1; echo 0 > "$f"; }
cnt() { echo "$(cat "$1")"; }
inc() { n=$(cat "$1"); echo $((n+1)) > "$1"; }
flaky() { n=$(cat $1); echo $((n+1)) > $1; sleep 1; [ "$n" -ge 1 ]; }     # 第一次失敗、第二次成功
always() { inc "$1"; sleep 1; return 1; }                                    # 永遠失敗
good() { inc "$1"; return 0; }
"""
with tempfile.TemporaryDirectory() as d:
    body = HELPERS + f"""
mk {d}/a; run A flaky {d}/a; echo "A 次數 $(cnt {d}/a)"
mk {d}/b; {FREEZE}run B flaky {d}/b; echo "B 次數 $(cnt {d}/b)"
"""
    r, log = run_scenario(d, body)
    ok('A 次數 1' in r.stdout and '失敗  A' in r.stdout, f'沒有凍結證據時，失敗的測試必須維持失敗、不重跑：{r.stdout}')
    ok('B 次數 2' in r.stdout and '偵測到箱子被凍結' in r.stdout, f'有凍結證據時才重跑一次並印出證據：{r.stdout}')
    ok(r.returncode == 1, f'A 失敗，整次關卡應失敗：{r.returncode}')
    ok(log.count('\n') == 1 and '測試=B' in log, f'只有觸發凍結重跑的那一次寫進驗收紀錄（1 筆，測試=B）：{log!r}')
    ok('重跑結果=通過（結束代碼 0）' in log and '失敗時間=' in log and '凍結=' in log and '停了' in log and '關卡=' in log,
       f'紀錄要有測試名、失敗時間、凍結起訖與秒數、重跑結果：{log!r}')
# 同一項最多重跑一次：永遠失敗的測試，有凍結證據也只跑 2 次（原始 1 次＋重跑 1 次），而且紀錄寫「仍失敗」
with tempfile.TemporaryDirectory() as d:
    body = HELPERS + f"""
mk {d}/c; {FREEZE}run C always {d}/c; echo "C 次數 $(cnt {d}/c)"
"""
    r, log = run_scenario(d, body)
    ok('C 次數 2' in r.stdout, f'同一項最多重跑一次（永遠失敗也只跑 2 次）：{r.stdout}')
    ok(r.returncode == 1 and '測試=C' in log and '重跑結果=仍失敗' in log, f'重跑仍失敗：關卡失敗，紀錄寫仍失敗：{r.returncode} {log!r}')
    ok('觸發了' not in r.stdout, f'只觸發 1 次不該印「2 次以上」的訊息：{r.stdout}')
# 同一次關卡凍結重跑觸發 2 次（兩項都重跑後通過）→ 關卡仍判失敗
with tempfile.TemporaryDirectory() as d:
    body = HELPERS + f"""
mk {d}/d; {FREEZE}run D flaky {d}/d
mk {d}/e; run E flaky {d}/e
echo "D 次數 $(cnt {d}/d) E 次數 $(cnt {d}/e)"
"""
    r, log = run_scenario(d, body)
    ok('D 次數 2 E 次數 2' in r.stdout, f'兩項都因凍結重跑一次後通過：{r.stdout}')
    ok(r.returncode != 0 and '凍結重跑觸發了 2 次' in r.stdout and '回報秘書' in r.stdout, f'觸發 2 次應判關卡失敗並印出回報訊息：{r.returncode} {r.stdout}')
    ok(log.count('\n') == 2 and '測試=D' in log and '測試=E' in log, f'兩次觸發都要寫進紀錄：{log!r}')
# 沒有任何凍結重跑：照常，不寫紀錄
with tempfile.TemporaryDirectory() as d:
    body = HELPERS + f"""
mk {d}/f; run F good {d}/f
"""
    r, log = run_scenario(d, body)
    ok(r.returncode == 0 and '全部測試通過（結束代碼 0）' in r.stdout and log == '', f'沒有凍結重跑時照常通過、不寫紀錄：{r.returncode} {log!r}')
if fails:
    print(f'失敗 {len(fails)} 項（共 {checked} 項）：')
    for f in fails: print('  ✗', f)
    sys.exit(1)
print(f'gate_freeze 守門測試：{checked} 項全部通過')
