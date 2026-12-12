
import json, sys
from playwright.sync_api import sync_playwright
B='http://localhost:8799'
res=[]; fails=[]
def ok(c,m):
    res.append((bool(c),m))
    if not c: fails.append(m)
    print(('PASS ' if c else 'FAIL ')+m)
with sync_playwright() as p:
    br=p.chromium.launch(executable_path='/usr/bin/google-chrome',headless=True,args=['--no-sandbox'])
    for name,vp,navcap in (('桌機',{'width':1280,'height':900},70),('手機',{'width':390,'height':844},114)):
        ctx=br.new_context(viewport=vp, is_mobile=(name=='手機'), has_touch=(name=='手機'))
        pg=ctx.new_page()
        errs=[]; bad=[]; writes=[]
        pg.on('console',lambda m: errs.append(m.text) if m.type=='error' else None)
        pg.on('pageerror',lambda e: errs.append('PAGEERR '+str(e)))
        pg.on('response',lambda r: bad.append(f'{r.status} {r.url}') if r.status>=400 else None)
        pg.on('request',lambda r: writes.append(r.method+' '+r.url) if r.method not in ('GET','HEAD') else None)
        fontreq=[]
        pg.on('requestfinished',lambda r: fontreq.append(r.url) if '.woff2' in r.url else None)
        # 1 redirect
        pg.goto(B+'/cuisine-report'); pg.wait_for_load_state('networkidle')
        ok(pg.url==B+'/explore/', f'{name} /cuisine-report 導向 {pg.url}')
        # 2 home nav
        pg.goto(B+'/'); pg.wait_for_load_state('networkidle')
        h=pg.evaluate("document.querySelector('header.top').getBoundingClientRect().height")
        ok(h<=navcap, f'{name} 首頁導覽列高度 {h:.0f}px ≤ {navcap}')
        pg.locator('.top-nav a', has_text='菜系分析').scroll_into_view_if_needed()
        pg.locator('.top-nav a', has_text='菜系分析').click(); pg.wait_for_load_state('networkidle')
        ok(pg.url==B+'/explore/', f'{name} 首頁點「菜系分析」→ {pg.url}')
        # 3 overview
        pg.wait_for_selector('#app *',timeout=8000); pg.wait_for_timeout(800)
        sb=pg.evaluate("document.querySelector('.sb').getBoundingClientRect().height")
        ok(sb<=navcap, f'{name} /explore/ 頂欄高度 {sb:.0f}px ≤ {navcap}')
        cur=pg.evaluate("[...document.querySelectorAll('.sb [aria-current=page]')].map(a=>a.textContent+'|'+a.getAttribute('href'))")
        ok(cur==['菜系分析|/explore/'], f'{name} 頂欄 aria-current={cur}')
        vis=pg.evaluate("(()=>{const a=document.querySelector('.sb-pill[aria-current=page]').getBoundingClientRect();return a.left>=0&&a.right<=innerWidth})()")
        ok(vis, f'{name} 目前頁按鈕在畫面內')
        ok(pg.evaluate("document.documentElement.scrollWidth<=innerWidth+1"), f'{name} /explore/ 無橫向溢出')
        ok(pg.locator('#app').inner_text()!='' and pg.locator('#groups [data-g]').count()>0, f'{name} 前導頁渲染 groups={pg.locator("#groups [data-g]").count()}')
        # 4 blocks: groups, pantry steps, similar groups, matrix
        pg.locator('#groups [data-g]').first.click(); pg.wait_for_timeout(200)
        ok(pg.locator('#subs').inner_text().strip()!='', f'{name} 互動區塊1：做法大類展開子類')
        st=pg.locator('#pantry [data-step]')
        ok(st.count()>3, f'{name} 互動區塊2：備料階梯 {st.count()} 步')
        st.nth(2).click(); pg.wait_for_timeout(200)
        pl=pg.locator('#plist')
        ok(pl.locator('a.rlink').count()>0, f'{name} 區塊2點階梯→列出食譜 {pl.locator("a.rlink").count()} 道')
        pg.locator('#pv [data-v]').nth(1).click(); pg.wait_for_timeout(200)
        pg.locator('#gcards [data-grp]').first.click(); pg.wait_for_timeout(200)
        ok(pg.locator('#glist a.rlink').count()>0, f'{name} 互動區塊3：相近群組→食譜 {pg.locator("#glist a.rlink").count()}')
        pg.locator('#mxwrap [data-mx]').first.click(); pg.wait_for_timeout(200)
        ok(pg.locator('#matrix a.rlink, #mlist a.rlink').count()>0 or pg.locator('#matrix').inner_text().strip()!='', f'{name} 互動區塊4：矩陣點格子')
        # glossary dialog
        pg.locator('.top-btn').click(); pg.wait_for_timeout(300)
        n=pg.locator('.gl-item').count()
        ok(pg.locator('.gl-back').is_visible() and n>=54, f'{name} 詞彙小字典開啟，詞條 {n}')
        pg.locator('.gl-tools input').fill('乾煸'); pg.wait_for_timeout(200)
        ok(pg.locator('.gl-item').count()>=1, f'{name} 字典搜尋「乾煸」{pg.locator(".gl-item").count()} 筆')
        pg.keyboard.press('Escape')
        # term-tip
        tt=pg.locator('.term-tip')
        ok(tt.count()>0, f'{name} 前導頁白話詞標記 {tt.count()} 個')
        t0=tt.first; t0.scroll_into_view_if_needed(); t0.click(); pg.wait_for_timeout(200)
        ok(pg.locator('.tip-pop').is_visible() and len(pg.locator('.tip-pop').inner_text())>5, f'{name} 點詞→白話解說：{pg.locator(".tip-pop").inner_text()[:30]!r}')
        pg.mouse.click(5,5) if name=='桌機' else pg.evaluate("document.body.click()")
        # 5 cn8
        pg.locator('.tabs a', has_text='中華八大').click(); pg.wait_for_load_state('networkidle'); pg.wait_for_timeout(800)
        ok(pg.url.split('#')[0]==B+'/explore/cn8', f'{name} 分頁→{pg.url}')
        ok(pg.locator('.sb [aria-current=page]').count()==1, f'{name} cn8 頂欄 aria-current 1 個')
        ok(pg.locator('#pane svg').count()>=1, f'{name} cn8 SVG 載入')
        if name=='桌機':
            pg.locator('#pane svg [data-cuisine]').first.click(force=True)
        else:
            pg.locator('#chips [data-c]').nth(1).click()
        pg.wait_for_timeout(300)
        det=pg.locator('#detail').inner_text()
        ok(len(det)>50, f'{name} cn8 選菜系→詳情 {len(det)} 字')
        rl=pg.locator('#detail a.rlink')
        ok(rl.count()>0, f'{name} cn8 看食譜連結 {rl.count()} 個，href={rl.first.get_attribute("href")}')
        pg.locator('#duel .quiz [data-ans]').first.click(); pg.wait_for_timeout(200)
        ok(pg.locator('#duel .quiz .ans').first.inner_text().strip()!='', f'{name} cn8 小測驗作答')
        href=rl.first.get_attribute('href')
        rl.first.scroll_into_view_if_needed(); rl.first.click(); pg.wait_for_load_state('networkidle')
        ok(pg.url.startswith(B+'/recipes/') and pg.locator('h1').count()>0, f'{name} 點看食譜 → {pg.url}')
        # 6 west20
        pg.goto(B+'/explore/west20'); pg.wait_for_load_state('networkidle'); pg.wait_for_timeout(800)
        ok(pg.locator('#pane svg').count()>=1, f'{name} west20 SVG 載入')
        pg.locator('#chips [data-c]').nth(2).click(); pg.wait_for_timeout(300)
        ok(len(pg.locator('#detail').inner_text())>50, f'{name} west20 選菜系→詳情')
        rl=pg.locator('#detail a.rlink'); n=rl.count()
        ok(n>0, f'{name} west20 看食譜連結 {n} 個')
        rl.first.click(); pg.wait_for_load_state('networkidle')
        ok(pg.url.startswith(B+'/recipes/') and pg.locator('h1').count()>0, f'{name} west20 點食譜 → {pg.url}')
        pg.goto(B+'/explore/west20'); pg.wait_for_load_state('networkidle'); pg.wait_for_timeout(500)
        pg.locator('#blocks [data-b]').nth(1).click(); pg.wait_for_timeout(200)
        pg.locator('#ktabs [data-k]').nth(1).click(); pg.wait_for_timeout(200)
        ok(pg.locator('#rank .barrow').count()>0, f'{name} west20 板塊/線索排行互動')
        # 7 /explore (no slash) and cn8.html redirects
        pg.goto(B+'/explore'); ok(pg.url==B+'/explore/', f'{name} /explore → {pg.url}')
        # 8 fonts
        pg.goto(B+'/explore/cn8'); pg.wait_for_load_state('networkidle')
        fam=pg.evaluate("getComputedStyle(document.body).fontFamily")
        loaded=pg.evaluate("[...document.fonts].filter(f=>f.status=='loaded').map(f=>f.family+f.weight)")
        ok(any('Noto Sans TC' in x for x in loaded), f'{name} 字型載入 {loaded}')
        ok(all('/assets/zd-1.2.1/fonts/' in u for u in fontreq), f'{name} 字型都來自 /assets/zd-1.2.1/fonts/')
        ok(not bad, f'{name} 無 4xx/5xx：{bad}')
        ok(not errs, f'{name} 無 console error/pageerror：{errs}')
        ok(not writes, f'{name} 無非 GET 請求：{writes}')
        # 首頁/其他頁導覽高度回歸
        for u in ('/week-menu','/shopping','/fridge','/seasonings','/conversions'):
            pg.goto(B+u); pg.wait_for_load_state('networkidle')
            hh=pg.evaluate("document.querySelector('header.top').getBoundingClientRect().height")
            cur=pg.evaluate("[...document.querySelectorAll('.top-nav [aria-current=page]')].map(a=>a.getAttribute('href'))")
            ok(hh<=navcap and cur==[u], f'{name} {u} 導覽高度 {hh:.0f}px，current={cur}')
            ok(pg.locator('.top-nav a[href="/explore/"]').count()==1, f'{name} {u} 頂欄含 /explore/')
        pg.screenshot(path=f'/tmp/explore_{name}.png')
        ctx.close()
    br.close()
print('TOTAL',len(res),'FAIL',len(fails))
sys.exit(1 if fails else 0)
