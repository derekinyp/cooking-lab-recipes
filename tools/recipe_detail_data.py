"""單道菜頁的純結構化資料（存進 D1 recipes.detail_json）。

只放「內容」：清理過的中文文字、份量數字、步驟關係圖、分組；不放任何 HTML 標籤、CSS class 或版面文案。
版面（HTML 模板、流程圖幾何、標題文案、按鈕）全在 app/src/lib/recipe_detail.ts，
所以之後改單道菜外觀只動 Worker，D1 的 detail_json 與 content_hash 不變，同步 0 寫入。

本檔逐項對照 site/build_site.py 的 recipe_page() 取資料，結果交給 TypeScript 模板渲染；
tools/check_detail_render.py 會把 386 道的 TS 渲染結果和 recipe_page() 逐字比對。
"""
from __future__ import annotations

import re

import build_site as BS

DETAIL_VERSION = 1


def _s(v):
    """Python 寫進 HTML 屬性時的原樣字串（例如 200、0.5、None），TS 端直接放進 data-v／data-u。"""
    return str(v)


def qty_data(q: dict, label: str, ing: dict | None, m: dict) -> dict:
    """對應 qty_html0()：回傳份量的結構化描述。"""
    v = q.get('value'); u = q.get('unit')
    if v is None and (q.get('min') is not None or q.get('max') is not None):
        return range_data(q, label)
    if v is not None:
        out = {'k': 'v', 'v': _s(v), 'u': _s(u), 'w': BS.unit_word(u, label), 'n': BS.fmt_num(v, u)}
        if u in ('bicchiere', 'cucchiaio'):
            out['it'] = u
        it = BS.conv_for(ing) if ing is not None else None
        if it:
            out['cv'] = {'g': _s(v), 'k': BS.CONV['items'].index(it), 't': BS.conv_text(v, it)}
        return out
    if q.get('qualitative'):
        return {'k': 'ql', 't': m['clean'](q['qualitative'])}
    return {'k': 'na'}


def range_data(q: dict, label: str) -> dict:
    mn, mx, u = q.get('min'), q.get('max'), q.get('unit')
    out = {'k': 'r'}
    if mn is not None:
        out['a'] = {'v': _s(mn), 'u': _s(u), 'n': BS.fmt_num(mn, u)}
    if mx is not None:
        out['b'] = {'v': _s(mx), 'u': _s(u), 'w': BS.unit_word(u, label), 'n': BS.fmt_num(mx, u)}
    return out


def sug_text(iid: str, m: dict) -> str:
    o = (m['ov'].get('ing') or {}).get(iid) or {}
    t = o.get('confirmed') or o.get('suggest')
    t = BS.pub_ok(t, iid + ' 目測量') if t else None
    return t or ''


def ing_item(ing: dict, m: dict) -> dict:
    note = BS.pub_ok(((m['ov'].get('ing') or {}).get(ing['id']) or {}).get('note'), m['rid'] + ' ' + ing['id'] + ' note')
    out = {
        'l': m['clean'](ing['label']),
        'q': qty_data(ing['qty'], ing['label'], ing, m),
    }
    if ing.get('optional') and '可省' not in ing['label']:
        out['opt'] = 1
    if ing.get('product') and '市售' not in ing['label'] and '購買' not in ing['label']:
        out['buy'] = 1
    if note:
        out['note'] = note
    sg = sug_text(ing['id'], m)
    if sg:
        out['sug'] = sg
    return out


def ingredients_data(m: dict) -> list:
    main = [i for i in m['flat']['ings'] if i['_comp'] is None]
    groups = [{'items': [ing_item(i, m) for i in main]}]
    for c in m['flat']['comps']:
        its = [i for i in m['flat']['ings'] if i['_comp'] and i['_comp']['id'] == c['id']]
        if not its:
            continue
        g = {'name': c['name'], 'items': [ing_item(i, m) for i in its]}
        if c['make_ahead']:
            g['ahead'] = 1
        if c.get('parent'):
            g['parent'] = c['parent']['name']
        groups.append(g)
    return groups


def two_data(m: dict):
    t = m['ov'].get('two_serving')
    if not t:
        return None
    rows = []
    for r in t['rows']:
        two = BS.pub_ok(r.get('two'), m['rid'] + ' two')
        if not two:
            continue
        rows.append([str(r['item']), str(r['orig']), two])
    if not rows:
        return None
    return {'title': t.get('title', '兩人份怎麼抓'), 'intro': BS.pub_ok(t.get('intro', ''), m['rid'] + ' two.intro') or '', 'rows': rows}


def shopping_data(m: dict) -> list:
    """對應 shopping_html()：分組、合併同名材料、加總份量。"""
    FAMILY = BS.FAMILY_GROUP
    groups = {'生鮮與主料': {}, '調味料與乾貨': {}, FAMILY: {}}
    for i in m['flat']['ings']:
        con = i['concept'] if isinstance(i['concept'], str) else '+'.join(i['concept'])
        if con in BS.SKIP_SHOP:
            continue
        g = FAMILY if BS.is_family_staple(i) else ('調味料與乾貨' if i['role'] in BS.SEASON_ROLES else '生鮮與主料')
        name = BS.VZH.get(con) or BS.strip_paren(BS.s2t(i['label']))
        if '辣椒油' in i['label']:
            name = '辣椒油（市售）'
        q = i['qty']; key = (name, q.get('unit') if q.get('value') is not None else None)
        e = groups[g].setdefault(key, dict(name=name, v=0.0, u=q.get('unit'), has=False, qual=[], miss=False, opt=True, label=BS.s2t(i['label']), ids=[]))
        e['ids'].append(i['id'])
        e['opt'] = e['opt'] and bool(i.get('optional'))
        if q.get('value') is not None:
            e['v'] += q['value']; e['has'] = True
        elif q.get('min') is not None or q.get('max') is not None:
            e.setdefault('rng', []).append(range_data(q, i['label']))
        elif q.get('qualitative'):
            e['qual'].append(m['clean'](q['qualitative']))
        else:
            e['miss'] = True
    out = []
    for g, items in groups.items():
        if not items:
            continue
        lis = []
        for e in items.values():
            if e['has']:
                qd = {'k': 'v', 'v': _s(round(e['v'], 4)), 'u': _s(e['u']), 'w': BS.unit_word(e['u'], e['label']), 'n': BS.fmt_num(e['v'], e['u'])}
            elif e.get('rng'):
                qd = {'k': 'rs', 'rs': e['rng']}
            elif e['qual']:
                qd = {'k': 'ql', 't': '、'.join(dict.fromkeys(e['qual']))}
            else:
                qd = {'k': 'na'}
            it = {'name': e['name'], 'q': qd}
            sugs = [t for t in dict.fromkeys(sug_text(x, m) for x in e['ids']) if t]
            if sugs:
                it['sug'] = sugs
            if e['opt']:
                it['opt'] = 1
            lis.append(it)
        grp = {'g': g, 'items': lis}
        if g == FAMILY:
            grp['fam'] = 1
        out.append(grp)
    return out


def flow_data(m: dict) -> dict:
    """流程圖的純關係資料：步驟節點（文字）、依賴邊、所屬醬料組；版面座標由 TS 端計算。"""
    order, deps = m['order'], m['deps']
    idx = {a['id']: k for k, a in enumerate(order)}
    comps = m['flat']['comps']
    cidx = {c['id']: k for k, c in enumerate(comps)}
    nodes = []
    for a in order:
        i = a['id']
        t = BS.step_title(a, m)
        l1 = t if len(t) <= 7 else ((m['ov'].get('steps') or {}).get(i) or {}).get('flow') or BS.VZH.get(a['technique'], BS.trunc(t, 7))
        names = [BS.strip_paren(BS.s2t(m['ings'][x_]['label'])) for x_ in a.get('inputs') or [] if x_ in m['ings']]
        l2 = '、'.join(names) if names else BS.step_tool(a, m)
        nd = {'l1': l1, 'l2': l2, 'd': sorted(idx[p] for p in deps[i])}
        c = a['_comp']
        if c:
            nd['c'] = cidx[c['id']]
            if c.get('parent'):
                nd['pc'] = cidx[c['parent']['id']]
        nodes.append(nd)
    return {'nodes': nodes, 'comps': [{'name': c['name'], 'depth': c['depth']} for c in comps]}


def step_data(a: dict, m: dict, step_lane: dict, over: dict) -> dict:
    """對應 steps_html() 的一步。heat／dur 等欄位已是最終要顯示的文字（未跳脫）。"""
    i = a['id']; num = m['num']; o = (m['ov'].get('steps') or {}).get(i) or {}; p = a.get('params') or {}
    ins = []
    for x in a.get('inputs') or []:
        if x in m['ings']:
            ing = m['ings'][x]
            it = {'l': m['clean'](ing['label']), 'q': qty_data(ing['qty'], ing['label'], ing, m)}
            sg = sug_text(ing['id'], m)
            if sg:
                it['sug'] = sg
            ins.append(it)
        elif x in m['prod']:
            ins.append({'from': num[m['prod'][x]], 'l': BS.state_label(x, m)})
    heat_raw = BS.raw_or_none((p.get('heat') or {}).get('raw'), m, i + ' 火候')
    heat = BS.pub_ok(o.get('heat'), i + ' 火候') or (BS.html.unescape(heat_raw) if heat_raw else None) or (BS.VZH.get((p.get('heat') or {}).get('level') or '', None))
    dur_raw = BS.raw_or_none((p.get('duration') or {}).get('raw'), m, i + ' 時間')
    dur = BS.pub_ok(o.get('time'), i + ' 時間') or (BS.html.unescape(dur_raw) if dur_raw else None) or BS.fmt_dur(p.get('duration') or {})
    temp = None
    tp = p.get('temperature')
    if tp:
        temp = BS.pub_ok(o.get('temp'), i + ' 溫度') or BS.zh_only(tp.get('raw'), m, i + ' 溫度') or ''
        if tp.get('min_c') is not None or tp.get('max_c') is not None:
            temp = (temp + '。' if temp else '') + BS.NO_THERMO
    done = BS.pub_list(o.get('done'), i + ' done') if o.get('done') is not None else None
    if done is None:
        done = []
        for c in a.get('completion') or []:
            t = BS.zh_only(c.get('target'), m, i + ' 好了的樣子')
            if t:
                done.append(f'{m["clean"](c["observe"])}：{t}')
    done = list(done) + BS.pub_list(o.get('done_extra'), i + ' done_extra')
    tips = []
    for k in ('risk', 'constraint', 'control'):
        if a.get(k) and not o.get('hide_' + k):
            t = BS.zh_only(a[k], m, i + ' ' + k)
            if t:
                tips.append(t)
    ob = a.get('optional_branch')
    if ob and not o.get('hide_branch'):
        t_ = BS.pub_ok(f'可以選擇做（{m["clean"](ob.get("at", ""))}）：{m["clean"](ob.get("action", ""))}', i + ' branch')
        if t_:
            tips.append(t_)
    tips += BS.pub_list(o.get('tips'), i + ' tips')
    kind, ln, ltool = step_lane[i]
    heat_step = BS.is_heat_step(a)
    out = {
        'n': num[i],
        't': BS.step_title(a, m),
        'lane': [kind, ln, ltool],
    }
    ov_ = sorted(num[b] for b in over.get(i, ()) if b in num)
    if ov_:
        out['par'] = ov_
    if a['_comp']:
        out['sub'] = a['_comp']['name']
    if ins:
        out['ins'] = ins
    tool = BS.step_tool(a, m)
    E = BS.E
    if tool:
        alt = '' if o.get('tool') else ((m['ov'].get('tool_alts') or {}).get(a.get('tool') or '') or '')
        tool_h = E(tool) + (f'<br><span class="zd-small tool-alt">替代做法：{E(alt)}</span>' if alt else '')
        if not BS.FORB_RX.search(tool_h):
            out['tool'] = tool
            if alt:
                out['alt'] = alt
    # fact() 遇到空值或過程用語就不輸出；這裡用 Python 原本插入的字串做同樣判斷
    heat_py = BS.pub_ok(o.get('heat'), i + ' 火候') or heat_raw or (BS.VZH.get((p.get('heat') or {}).get('level') or '', None))
    dur_py = BS.pub_ok(o.get('time'), i + ' 時間') or dur_raw or BS.fmt_dur(p.get('duration') or {})
    if heat and not BS.FORB_RX.search(heat_py):
        out['heat'] = heat
    if dur and not BS.FORB_RX.search(dur_py):
        out['dur'] = dur
    if temp and not BS.FORB_RX.search(E(temp)):
        out['temp'] = temp
    if done:
        out['done'] = done
    if tips:
        out['tips'] = tips
    return out


def phases_data(m: dict) -> list:
    out = []
    for a, b, acts in BS.phases(m):
        kind = {'可以先做好': 'ahead', '先備好': 'prep', '開火做': 'fire'}[a]
        ph = {'k': kind, 'steps': [m['num'][x['id']] for x in acts]}
        if kind == 'ahead':
            ph['name'] = b.split('：前一天或開火前做好放著')[0]
        out.append(ph)
    return out


def serving_data(m: dict) -> list:
    sv = m['d'].get('serving') or {}
    ovs = m['ov'].get('serving')
    lis = []
    if ovs is not None:
        lis = BS.pub_list(ovs, m['rid'] + ' serving')
    else:
        for c in sv.get('completion') or []:
            t = m['clean'](c.get('target'))
            if t and not re.search(r'[A-Za-z]{3,}', t):
                lis.append(f'{m["clean"](c["observe"])}：{t}')
    st = sv.get('sensory_target') or {}
    for k, lab in (('color', '顏色'), ('taste', '味道'), ('texture', '口感')):
        if st.get(k):
            t = m['clean'](st[k])
            if not re.search(r'[A-Za-z]{3,}', t):
                lis.append(f'{lab}：{t}')
    return [x for x in (BS.scrub_basis(x) for x in lis) if x and not BS.FORB_RX.search(x)]


def notes_data(m: dict) -> dict:
    out = {}
    for key in ('notes', 'compare'):
        xs = BS.pub_list(m['ov'].get(key), f'{m["rid"]} {key}')
        if xs:
            out[key] = list(xs)
    return out


def also_data(m: dict) -> list:
    rows = []
    for x in m['ov'].get('also') or []:
        name, text = BS.pub_ok(x.get('name'), m['rid'] + ' also.name'), BS.pub_ok(x.get('text'), m['rid'] + ' also.text')
        if name and text:
            rows.append([name, text])
    return rows


def like_data(m: dict, models: dict, plan: dict) -> list:
    """「你可能也想做」卡片資料（首頁同款卡片）。"""
    e = BS.ALSO_LIKE.get(m['slug']) or {}
    cards = []
    for r in e.get('recs') or []:
        rm = models.get(r['slug'])
        if rm is None or r['slug'] == m['slug']:
            continue
        fc = BS.dish_facets(rm, plan)
        photo = BS.dish_photo(rm['slug'])
        cards.append({
            'slug': rm['slug'],
            'name': rm['name'],
            'cuis': BS.region_label(rm, plan),
            'fc': [[k, '|'.join(fc[k])] for k, _ in BS.FACET_GROUPS],
            'thumb': photo['thumb'] if photo else '',
            'tag': rm['tag'],
            'card': BS.pub_ok(rm['ov'].get('card'), rm['rid'] + ' card') or BS.pub_ok(rm['clean'](rm['r'].get('summary') or ''), rm['rid'] + ' summary') or '',
            'meta': BS.card_meta(rm),
        })
    return cards


def detail_data(m: dict, models: dict, plan: dict) -> dict:
    ov = m['ov']; r = m['r']
    step_lane, maxc, over = BS.lanes(m)
    variant = BS.pub_ok(ov.get('variant'), m['rid'] + ' variant') or (BS.pub_ok(m['clean'](r.get('variant')), m['rid'] + ' variant') if r.get('variant') else '')
    prep_ahead = BS.pub_ok((m['d'].get('notes') or {}).get('prep_ahead'), m['rid'] + ' prep_ahead')
    adapted = BS.TX.get_store(BS.ROOT).adapted_from(m['slug'], m['name'])
    photo = BS.dish_photo(m['slug'])
    sv = (r.get('servings') or {}).get('value')
    try:
        base = float(sv) if sv else 0
    except (TypeError, ValueError):
        base = 0
    d = {
        'v': DETAIL_VERSION,
        'name': m['name'],
        'cuis': BS.region_label(m),
        'tag': m['tag'],
        'base': base if base > 0 else 0,
        'ings': ingredients_data(m),
        'shop': shopping_data(m),
        'flow': flow_data(m),
        'steps': [step_data(a, m, step_lane, over) for a in m['order']],
        'phases': phases_data(m),
        'maxc': maxc,
        'srcs': [[BS.s2t(s['title']), s.get('url') or ''] for s in m['srcs']],
    }
    if variant:
        d['variant'] = variant
    if adapted == '炸':
        d['adapted'] = '炸'
    if prep_ahead:
        d['prep'] = prep_ahead
    if photo:
        d['photo'] = photo['full']
    if ov.get('burners'):
        d['burners'] = ov['burners']
    if any(v[0] == 'cooker' for v in step_lane.values()):
        d['cooker'] = 1
    two = two_data(m)
    if two:
        d['two'] = two
    sv_ = serving_data(m)
    if sv_:
        d['serving'] = sv_
    nt = notes_data(m)
    if nt:
        d['notes'] = nt
    al = also_data(m)
    if al:
        d['also'] = al
    lk = like_data(m, models, plan)
    if lk:
        d['like'] = lk
    return d
