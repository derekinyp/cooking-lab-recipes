// app/src/lib/recipe_detail.ts
// 單道菜頁 HTML 模板：由 site/build_site.py 的 recipe_page() 逐字移植，
// 輸入為 tools/recipe_detail_data.py 產生的純結構化 JSON。
// 輸出等同 rewrite_detail_html(recipe_page(m))，路徑已直接寫成動態路由形式。
// 無外部套件，strict 模式。

// ------------------------------------------------------------------ 型別

/** 數值份量（k='v'）：v/u/n 皆為 Python 原樣字串 */
export interface QtyValue {
  k: 'v';
  v: string;
  u: string;
  w: string;
  n: string;
  /** 義式的杯／匙註記 */
  it?: 'bicchiere' | 'cucchiaio';
  /** 量匙換算 */
  cv?: { g: string; k: number; t: string };
}

export interface RangeA { v: string; u: string; n: string }
export interface RangeB { v: string; u: string; w: string; n: string }

/** 範圍份量（k='r'） */
export interface QtyRange {
  k: 'r';
  a?: RangeA;
  b?: RangeB;
}

export interface QtyQual { k: 'ql'; t: string }
export interface QtyNa { k: 'na' }
/** 購物清單專用：多個範圍合併 */
export interface QtyRanges { k: 'rs'; rs: QtyRange[] }

export type Qty = QtyValue | QtyRange | QtyQual | QtyNa;
export type ShopQty = QtyValue | QtyRanges | QtyQual | QtyNa;

export interface IngItem {
  l: string;
  q: Qty;
  opt?: number;
  buy?: number;
  note?: string;
  sug?: string;
}

export interface IngGroup {
  /** 主菜群組沒有 name */
  name?: string;
  items: IngItem[];
  ahead?: number;
  parent?: string;
}

export interface ShopItem {
  name: string;
  q: ShopQty;
  sug?: string[];
  opt?: number;
}

export interface ShopGroup {
  g: string;
  items: ShopItem[];
  fam?: number;
}

export interface FlowNode {
  l1: string;
  l2: string;
  /** 依賴的前驅節點索引 */
  d: number[];
  /** 所屬子食譜索引 */
  c?: number;
  /** 父子食譜索引 */
  pc?: number;
}

export interface FlowComp { name: string; depth: number }

export interface FlowData { nodes: FlowNode[]; comps: FlowComp[] }

export interface StepIn {
  /** 有 from 表示「第 N 步做好的…」 */
  from?: number;
  l: string;
  q?: Qty;
  sug?: string;
}

export type LaneKind = 'burner' | 'cooker' | 'none';

export interface StepData {
  n: number;
  t: string;
  lane: [LaneKind, number, string];
  par?: number[];
  sub?: string;
  ins?: StepIn[];
  tool?: string;
  alt?: string;
  heat?: string;
  dur?: string;
  temp?: string;
  done?: string[];
  tips?: string[];
}

export interface PhaseData {
  k: 'ahead' | 'prep' | 'fire';
  steps: number[];
  name?: string;
}

export interface TwoData {
  title: string;
  intro: string;
  rows: [string, string, string][];
}

export interface NotesData { notes?: string[]; compare?: string[] }

export interface LikeCard {
  slug: string;
  name: string;
  cuis: string;
  fc: [string, string][];
  /** 空字串表示無圖 */
  thumb: string;
  tag: TagKey;
  card: string;
  meta: string;
}

export type TagKey = 'quick' | 'mid' | 'long';

export interface DetailData {
  v: number;
  name: string;
  cuis: string;
  tag: TagKey;
  base: number;
  ings: IngGroup[];
  shop: ShopGroup[];
  flow: FlowData;
  steps: StepData[];
  phases: PhaseData[];
  maxc: number;
  srcs: [string, string][];
  variant?: string;
  adapted?: string;
  prep?: string;
  photo?: string;
  burners?: string;
  cooker?: number;
  two?: TwoData;
  /** 舊資料裡的「上桌」小段（網站已不顯示，欄位保留是為了相容同步進來的資料） */
  serving?: string[];
  notes?: NotesData;
  also?: [string, string][];
  like?: LikeCard[];
}

// ------------------------------------------------------------------ 共用工具

const TAGS: Record<TagKey, [string, string]> = {
  quick: ['平日可做（30 分鐘內）', 'ok'],
  mid: ['30–60 分鐘', 'na'],
  long: ['1 小時以上', 'na'],
};

/** 等同 Python html.escape(str(s), quote=True) */
function pyEsc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

/** 等同 Python float 的字串化：整數值印 "N.0"，否則 String(v) */
function pyFloat(v: number): string {
  return Number.isInteger(v) ? v.toFixed(1) : String(v);
}

/** 以 code point 計長度與切片的 trunc() */
function trunc(s: string, n: number): string {
  const cs = Array.from(s);
  return cs.length <= n ? s : cs.slice(0, n - 1).join('') + '…';
}

/** 份量人數：四捨五入到兩位，整數印整數 */
function fmtPeople(v: number): string {
  const r = Math.round(v * 100) / 100;
  return Number.isInteger(r) ? String(r) : String(r);
}

function tagBadge(tag: TagKey): string {
  const [t, cls] = TAGS[tag];
  return `<span class="zd-signal zd-signal--${cls} tag">${t}</span>`;
}

// ------------------------------------------------------------------ 份量

function rangeHtml(q: QtyRange): string {
  const a = q.a
    ? `<span class="q" data-v="${pyEsc(q.a.v)}" data-u="${pyEsc(q.a.u)}" data-w="">${q.a.n}</span>`
    : '';
  const b = q.b
    ? `<span class="q" data-v="${pyEsc(q.b.v)}" data-u="${pyEsc(q.b.u)}" data-w="${pyEsc(q.b.w)}">${q.b.n} ${pyEsc(q.b.w)}</span>`
    : '';
  return a + (a && b ? '–' : '') + b;
}

function valueSpan(q: QtyValue): string {
  return `<span class="q" data-v="${pyEsc(q.v)}" data-u="${pyEsc(q.u)}" data-w="${pyEsc(q.w)}">${q.n} ${pyEsc(q.w)}</span>`;
}

/** 對應 qty_html0()（材料與步驟用） */
function qtyHtml0(q: Qty): string {
  switch (q.k) {
    case 'v': {
      let note = '';
      if (q.it === 'bicchiere') note = '（義式食譜的杯，沒有固定容量）';
      else if (q.it === 'cucchiaio') note = '（義式食譜的匙，沒有固定容量）';
      let s = valueSpan(q) + note;
      if (q.cv) {
        s += `<span class="cv" data-g="${pyEsc(q.cv.g)}" data-k="${q.cv.k}">${pyEsc(q.cv.t)}</span>`;
      }
      return s;
    }
    case 'r':
      return rangeHtml(q);
    case 'ql':
      return `<span class="qual">${pyEsc(q.t)}</span>`;
    default:
      return '<span class="qual">適量</span>';
  }
}

function sugHtml(t: string | undefined): string {
  return t ? `<span class="sug">${pyEsc(t)}</span>` : '';
}

/** 對應 qty_html() */
function qtyHtml(q: Qty, sug?: string): string {
  return qtyHtml0(q) + sugHtml(sug);
}

/** 購物清單的份量（ql 不包 span） */
function shopQtyHtml(q: ShopQty): string {
  switch (q.k) {
    case 'v':
      return valueSpan(q);
    case 'rs':
      return q.rs.map(rangeHtml).join('、');
    case 'ql':
      return pyEsc(q.t);
    default:
      return '<span class="qual">適量</span>';
  }
}

// ------------------------------------------------------------------ 材料

function ingLi(it: IngItem): string {
  const opt = it.opt ? '（可省）' : '';
  const buy = it.buy ? '（買現成的）' : '';
  const nt = it.note ? `<span class="ing-note">${pyEsc(it.note)}</span>` : '';
  return `<li><span class="ing-name">${pyEsc(it.l)}${opt}${buy}${nt}</span><span class="ing-qty">${qtyHtml(it.q, it.sug)}</span></li>`;
}

function ingredientsHtml(groups: IngGroup[]): string {
  const cards: string[] = [];
  groups.forEach((g, idx) => {
    const lis = g.items.map(ingLi).join('');
    if (idx === 0) {
      cards.push(`<div class="card ing-col"><h3 class="ing-h">主菜</h3><ul class="ing-list">${lis}</ul></div>`);
      return;
    }
    const tag = g.ahead ? '可以先做' : '做菜時一起做';
    const parent = g.parent !== undefined ? `（${g.parent}裡的一部分）` : '';
    cards.push(
      `<div class="card ing-col sub-card"><h3 class="ing-h"><span class="sub-dot" aria-hidden="true"></span>${pyEsc(g.name ?? '')}</h3>` +
      `<p class="sub-tag">${tag}${pyEsc(parent)}</p><ul class="ing-list">${lis}</ul></div>`,
    );
  });
  return '<div class="ing-grid">' + cards.join('') + '</div>';
}

// ------------------------------------------------------------------ 兩人份

function twoHtml(t: TwoData | undefined): string {
  if (!t) return '';
  const rows = t.rows
    .map((r) => `<tr><td>${pyEsc(r[0])}</td><td>${pyEsc(r[1])}</td><td>${pyEsc(r[2])}</td></tr>`)
    .join('');
  return (
    `<section class="block" aria-labelledby="two-h"><h2 class="h2" id="two-h">${pyEsc(t.title)}</h2>` +
    `<p class="lead">${pyEsc(t.intro)}</p>` +
    '<div class="zd-table-wrap card"><table class="zd-table"><thead><tr><th>材料</th><th>食譜寫的</th><th>兩人份</th></tr></thead>' +
    `<tbody>${rows}</tbody></table></div></section>`
  );
}

// ------------------------------------------------------------------ 購物清單

function shoppingHtml(groups: ShopGroup[]): string {
  const buyLis: string[] = [];
  const famLis: string[] = [];
  for (const g of groups) {
    if (g.items.length === 0) continue;
    const fam = !!g.fam;
    for (const e of g.items) {
      const qty = shopQtyHtml(e.q) + (e.sug ?? []).map((s) => `<span class="sug">${pyEsc(s)}</span>`).join('');
      const opt = e.opt ? '（可省）' : '';
      const ck = fam ? ' checked' : '';
      const li = `<li><label><input type="checkbox"${ck}><span>${pyEsc(e.name)}${opt}</span></label><span class="ing-qty">${qty}</span></li>`;
      if (fam) famLis.push(li);
      else buyLis.push(li);
    }
  }
  const buyHtml = buyLis.length
    ? `<ul class="shop-list shop-list--single">${buyLis.join('')}</ul>`
    : '<p class="zd-small">這道菜用到的都是家裡常備材料。</p>';
  const famHtml = famLis.length
    ? `<details class="shop-pantry"><summary class="shop-pantry-s">家裡常備的先不列（${famLis.length} 樣）</summary><ul class="shop-list shop-list--pantry">${famLis.join('')}</ul></details>`
    : '';
  return (
    '<div class="card shop">' +
    '<p class="zd-small shop-menu-hint">要一次買好幾道菜，加進菜單卡就會幫你合併成一張清單。</p>' +
    buyHtml +
    famHtml +
    '<div class="shop-actions"><button type="button" class="zd-btn zd-btn--secondary copy-shop">複製未買項目</button><span class="shop-msg" role="status" aria-live="polite"></span></div>' +
    '</div>'
  );
}

// ------------------------------------------------------------------ 流程圖

const COLW = 190;
const NODEW = 168;
const NODEH = 58;
const ROWH = 100;
const TOP = 20;

/** 回傳 [svg, W]；X() 為 float，Y() 為 int，照 Python 型別輸出 */
function flowSvg(name: string, flow: FlowData): [string, number] {
  const nodes = flow.nodes;
  const N = nodes.length;
  const num = nodes.map((_, k) => k + 1);
  const row: number[] = new Array<number>(N).fill(0);
  const col: number[] = new Array<number>(N).fill(0);
  const continued = new Set<number>();
  let ncol = 0;

  // 排 row / col
  for (let i = 0; i < N; i++) {
    const deps = nodes[i].d;
    row[i] = 1 + Math.max(-1, ...deps.map((p) => row[p]));
    let c: number | null = null;
    const sorted = [...deps].sort((p, q) => (row[q] - row[p]) || (num[p] - num[q]));
    for (const p of sorted) {
      if (!continued.has(p)) {
        c = col[p];
        continued.add(p);
        break;
      }
    }
    if (c === null) {
      c = ncol;
      ncol += 1;
    }
    col[i] = c;
  }

  const last = N - 1;
  const finRow = row[last] + 1;
  const W = ncol * COLW + 20;
  const H = TOP + (finRow + 1) * ROWH + 10;
  const X = (c: number): number => 10 + c * COLW + COLW / 2; // float
  const Y = (r: number): number => TOP + 26 + r * ROWH; // int
  const ids = nodes.map((_, k) => k);

  const o: string[] = [
    `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="flow-t" xmlns="http://www.w3.org/2000/svg" style="--fw:${W}">`,
    `<title id="flow-t">${pyEsc(name)}流程圖：由上往下，每個方塊是一個步驟，線表示做好的東西交給下一步</title>`,
    '<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="fl-ah"/></marker></defs>',
  ];

  // 子食譜框（rect 的 x,y,w,h 為 int）
  flow.comps.forEach((c, ci) => {
    const mem = ids.filter((i) => nodes[i].c !== undefined && (nodes[i].c === ci || nodes[i].pc === ci));
    if (mem.length === 0 || c.depth > 1) return; // 只畫最外層
    const c0 = Math.min(...mem.map((i) => col[i]));
    const c1 = Math.max(...mem.map((i) => col[i]));
    const r0 = Math.min(...mem.map((i) => row[i]));
    const r1 = Math.max(...mem.map((i) => row[i]));
    const memSet = new Set(mem);
    const inside = ids.filter((i) => c0 <= col[i] && col[i] <= c1 && r0 <= row[i] && row[i] <= r1 && !memSet.has(i));
    if (inside.length > 0) return;
    const dm = 2 - Math.min(c.depth, 2);
    const pad = 8 + 6 * dm;
    const x = 10 + c0 * COLW + pad - 4;
    const y = Y(r0) - 30 - dm * 4;
    const w = (c1 - c0 + 1) * COLW - 2 * pad + 8;
    const h = Y(r1) + NODEH + 12 - y;
    o.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" class="fl-group"/>`);
    const label = c.depth === 1 ? '醬料或配料：' + c.name : c.name;
    o.push(`<text x="${x + 10}" y="${y + 18}" class="fl-glabel">${pyEsc(trunc(label, Math.trunc(w / 13)))}</text>`);
  });

  // 線
  const edge = (x1: number, y1: number, x2: number, y2: number, chan: number | null): string => {
    if (Math.abs(x1 - x2) < 1 && chan === null) return `M${pyFloat(x1)},${y1} V${y2 - 2}`;
    if (chan === null) return `M${pyFloat(x1)},${y1} V${y2 - 16} H${pyFloat(x2)} V${y2 - 2}`;
    return `M${pyFloat(x1)},${y1} V${y1 + 12} H${pyFloat(chan)} V${y2 - 16} H${pyFloat(x2)} V${y2 - 2}`;
  };
  for (const i of ids) {
    const ps = [...nodes[i].d].sort((p, q) => (col[p] - col[q]) || (num[p] - num[q]));
    ps.forEach((p, k) => {
      const x1 = X(col[p]);
      const y1 = Y(row[p]) + NODEH;
      // len==1 時 dx 為 int 0，X+0 仍是 float；否則為 float
      const dx = ps.length === 1 ? 0 : -30 + (60 * k) / (ps.length - 1);
      const x2 = X(col[i]) + dx;
      const y2 = Y(row[i]);
      const between = ids.filter(
        (j) => j !== p && j !== i && row[p] < row[j] && row[j] < row[i] && (col[j] === col[p] || col[j] === col[i]),
      );
      let d: string;
      if (col[p] === col[i] && between.length === 0) {
        d = edge(x1, y1, x2, y2, null);
      } else if (row[i] === row[p] + 1 && between.length === 0) {
        d = edge(x1, y1, x2, y2, null);
      } else {
        const side = col[i] >= col[p] ? 1 : -1;
        const chan = X(col[p]) + (side * COLW) / 2;
        d = edge(x1, y1, x2, y2, chan);
      }
      const cls = nodes[p].c !== undefined ? 'fl-edge is-sub' : 'fl-edge';
      o.push(`<path d="${d}" class="${cls}" marker-end="url(#ah)"/>`);
    });
  }

  // 方塊
  for (const i of ids) {
    const nd = nodes[i];
    const x = X(col[i]) - NODEW / 2; // float
    const y = Y(row[i]);
    const kind = nd.c !== undefined ? 'fl-sub' : 'fl-step';
    const px = pyFloat(x);
    o.push(
      `<a href="#s${num[i]}" class="fl-link"><g class="fl-node ${kind}"><rect x="${px}" y="${y}" width="${NODEW}" height="${NODEH}" rx="12"/>` +
      `<circle cx="${pyFloat(x + 18)}" cy="${y + 20}" r="13" class="fl-num"/><text x="${pyFloat(x + 18)}" y="${y + 25}" text-anchor="middle" class="fl-numt">${num[i]}</text>` +
      `<text x="${pyFloat(x + 38)}" y="${y + 26}" class="fl-t1">${pyEsc(trunc(nd.l1, 8))}</text>` +
      `<text x="${pyFloat(x + 12)}" y="${y + 48}" class="fl-t2">${pyEsc(trunc(nd.l2, 11))}</text></g></a>`,
    );
  }

  // 完成方塊
  const fx = Math.max(X(col[last]), 100); // X 恆 ≥105，必為 float
  const fy = Y(finRow);
  o.push(
    `<path d="M${pyFloat(X(col[last]))},${Y(row[last]) + NODEH} V${fy - 16} H${pyFloat(fx)} V${fy - 2}" class="fl-edge" marker-end="url(#ah)"/>`,
  );
  o.push(
    `<g class="fl-node fl-final"><rect x="${pyFloat(fx - 90)}" y="${fy}" width="180" height="${NODEH}" rx="12"/>` +
    `<text x="${pyFloat(fx)}" y="${fy + 35}" text-anchor="middle" class="fl-t1">${pyEsc(trunc('完成：' + name, 12))}</text></g>`,
  );
  o.push('</svg>');
  return [o.join('\n'), W];
}

// ------------------------------------------------------------------ 步驟

function fact(label: string, val: string, cls = ''): string {
  return `<div class="fact ${cls}"><dt>${label}</dt><dd>${val}</dd></div>`;
}

function laneBadge(l: [LaneKind, number, string]): string {
  const [kind, n, tool] = l;
  if (kind === 'burner') return `<span class="lane lane-b${n}">爐口 ${n}・${pyEsc(tool)}</span>`;
  if (kind === 'cooker') return '<span class="lane lane-c">電鍋（不佔爐口）</span>';
  return '<span class="lane lane-n">不用開火</span>';
}

function stepHtml(s: StepData): string {
  const n = s.n;
  const ins = (s.ins ?? []).map((x) => {
    if (x.from !== undefined) {
      return `<li><span class="ing-name">第 ${x.from} 步做好的${pyEsc(x.l)}</span><span class="ing-qty"></span></li>`;
    }
    return `<li><span class="ing-name">${pyEsc(x.l)}</span><span class="ing-qty">${x.q ? qtyHtml(x.q, x.sug) : ''}</span></li>`;
  });
  const par = s.par && s.par.length
    ? `<span class="badge badge-par">可和第 ${s.par.join('、')} 步同時做</span>`
    : '';
  const sub = s.sub !== undefined ? `<span class="badge badge-sub">${pyEsc(s.sub)}</span>` : '';

  let facts = '';
  if (s.tool) {
    const toolH = pyEsc(s.tool) + (s.alt ? `<br><span class="zd-small tool-alt">替代做法：${pyEsc(s.alt)}</span>` : '');
    facts += fact('用什麼', toolH);
  }
  if (s.heat) facts += fact('火候', pyEsc(s.heat));
  if (s.dur) facts += fact('時間', pyEsc(s.dur));
  if (s.temp) facts += fact('溫度', pyEsc(s.temp));
  if (s.done && s.done.length) {
    facts += fact('好了的樣子', '<ul class="done-list">' + s.done.map((x) => `<li>${pyEsc(x)}</li>`).join('') + '</ul>', 'fact-done');
  }

  const insHtml = ins.length ? '<ul class="ing-list step-ins">' + ins.join('') + '</ul>' : '';
  const tipsHtml = (s.tips ?? []).map((t) => `<p class="tip">${pyEsc(t)}</p>`).join('');

  return [
    `<li class="step${s.sub !== undefined ? ' step-sub' : ''}" id="s${n}">`,
    `  <label class="step-check"><input type="checkbox" data-step="${n}"><span class="box" aria-hidden="true"></span><span class="zd-visually-hidden">完成第 ${n} 步</span></label>`,
    '  <div class="step-body">',
    `    <h3 class="step-h"><button type="button" class="step-tog" aria-expanded="true" aria-controls="sd${n}"><span class="step-no">${n}</span><span class="step-t">${pyEsc(s.t)}</span><span class="step-caret" aria-hidden="true"></span></button></h3>`,
    `    <p class="step-badges">${laneBadge(s.lane)}${sub}${par}</p>`,
    `    <div class="step-detail" id="sd${n}">`,
    `    ${insHtml}`,
    `    <dl class="facts">${facts}</dl>`,
    `    ${tipsHtml}`,
    '    </div>',
    '  </div>',
    '</li>',
  ].join('\n');
}

function phaseHead(p: PhaseData): [string, string] {
  if (p.k === 'ahead') return ['可以先做好', `${p.name ?? ''}：前一天或開火前做好放著`];
  if (p.k === 'prep') return ['先備好', '不用開火，順序不拘，可以先做'];
  return ['開火做', '照順序做；標「可同時」的才一起做'];
}

function cookHtml(d: DetailData): string {
  const byNum = new Map<number, string>();
  for (const s of d.steps) byNum.set(s.n, stepHtml(s));
  const summ = d.maxc
    ? `這道菜同時最多用 <b>${d.maxc} 口爐</b>` + (d.cooker ? '，電鍋不佔爐口' : '') + '。'
    : '這道菜不用開火。';
  const body = d.phases
    .map((p) => {
      const [a, b] = phaseHead(p);
      return (
        `<li class="cook-phase"><div class="tl-h"><span class="tl-name">${pyEsc(a)}</span><span class="tl-sub">${pyEsc(b)}</span></div>` +
        `<ol class="steps">${p.steps.map((n) => byNum.get(n) ?? '').join('')}</ol></li>`
      );
    })
    .join('');
  return (
    `<p class="burner-sum">${summ}${d.burners ? ' ' + pyEsc(d.burners) : ''}</p>` +
    `<div class="steps-bar"><span class="progress">已完成 0 / ${d.steps.length}</span><button type="button" class="zd-btn zd-btn--quiet reset">清除勾選</button></div>` +
    `<ol class="cook-phases">${body}</ol>`
  );
}

// ------------------------------------------------------------------ 其餘段落

function notesHtml(nt: NotesData | undefined): string {
  if (!nt) return '';
  let parts = '';
  const defs: [string[] | undefined, string][] = [
    [nt.notes, '做之前先知道'],
    [nt.compare, '和別的做法有什麼不同'],
  ];
  for (const [xs, ttl] of defs) {
    if (xs && xs.length) {
      parts += `<div class="note-block"><h3 class="h3">${ttl}</h3><ul>` + xs.map((x) => `<li>${pyEsc(x)}</li>`).join('') + '</ul></div>';
    }
  }
  return parts;
}

function sourcesHtml(srcs: [string, string][]): string {
  const lis = srcs.map(([title, url]) =>
    url
      ? `<li><a href="${pyEsc(url)}" target="_blank" rel="noopener noreferrer">${pyEsc(title)}</a></li>`
      : `<li>${pyEsc(title)}</li>`,
  );
  return '<ol class="src-list">' + lis.join('') + '</ol>';
}

function alsoHtml(rows: [string, string][] | undefined): string {
  if (!rows || rows.length === 0) return '';
  const lis = rows.map(([name, text]) => `<li><b>${pyEsc(name)}</b>：${pyEsc(text)}</li>`).join('');
  return (
    '\n<section class="block" aria-labelledby="also-h"><h2 class="h2" id="also-h">也可以這樣做</h2>' +
    `<div class="card notes"><ul class="also">${lis}</ul></div></section>`
  );
}

function likeCardHtml(c: LikeCard): string {
  const data = c.fc.map(([k, v]) => `data-${k}="${pyEsc(v)}"`).join(' ');
  const thumb = c.thumb
    ? `<img class="dc-photo" src="/assets/photos/${c.thumb}" width="640" height="480" alt="${pyEsc(c.name)}" decoding="async" loading="lazy">`
    : '';
  return (
    `<li class="dish-card card${c.thumb ? ' has-photo' : ''}" data-slug="${c.slug}" ${data}><a href="/recipes/${c.slug}">\n` +
    `${thumb}<p class="zd-kicker">${pyEsc(c.cuis)}</p><h2 class="h2 dc-name">${pyEsc(c.name)}</h2>\n` +
    `<p class="dc-tag">${tagBadge(c.tag)}</p>\n` +
    `<p class="dc-intro">${pyEsc(c.card)}</p>\n` +
    `<p class="zd-small dc-meta">${pyEsc(c.meta)}</p>\n` +
    '<p class="zd-small dc-hit" hidden></p></a></li>'
  );
}

function likeHtml(cards: LikeCard[] | undefined): string {
  if (!cards || cards.length === 0) return '';
  return (
    '\n<section class="block also-like" aria-labelledby="like-h"><h2 class="h2" id="like-h">你可能也想做</h2>' +
    '<p class="lead">做法、口味或主料相近的菜。</p>' +
    `<ul class="dish-grid like-grid">${cards.map(likeCardHtml).join('')}</ul></section>`
  );
}

// ------------------------------------------------------------------ 主函式

const JUMP: [string, string][] = [
  ['ing-h', '材料'],
  ['shop-h', '採買'],
  ['flow-h', '流程'],
  ['steps-h', '步驟'],
  ['src-h', '參考'],
];

export function renderRecipeDetail(d: DetailData, opts: { pick?: boolean; handsOnMin?: number | null } = {}): string {
  const photoHtml = d.photo
    ? '<figure class="dish-photo">' +
      `<img src="/assets/photos/${d.photo}" width="1152" height="864" ` +
      `alt="${pyEsc(d.name)}" decoding="async" fetchpriority="high">` +
      '</figure>'
    : '';

  const adaptedNote = d.adapted === '炸' ? '原為炸，家庭版改少油煎' : '';
  const handsChip =
    opts.handsOnMin && opts.handsOnMin > 0
      ? `<span class="zd-signal zd-signal--na tag tag-hands">動手 ${opts.handsOnMin} 分</span>`
      : '';
  const tagline =
    tagBadge(d.tag) +
    handsChip +
    (d.variant ? `<span class="variant">${pyEsc(d.variant)}</span>` : '') +
    (adaptedNote ? `<span class="variant">${pyEsc(adaptedNote)}</span>` : '');
  const prep = d.prep ? `<p class="prep"><b>先準備：</b>${pyEsc(d.prep)}</p>` : '';
  const jump = JUMP.map(([a, b]) => `<a href="#${a}">${b}</a>`).join('');

  // 份量按鈕
  const scaleSteps = [0.5, 1, 1.5, 2];
  const fallbackLabels = ['半份', '原份量', '1.5 倍', '2 倍'];
  const scaleBtns = scaleSteps
    .map((s, k) => {
      const lab = d.base > 0 ? `${fmtPeople(d.base * s)}人份` : fallbackLabels[k];
      return `<button type="button" class="scale-btn" data-s="${s}" aria-pressed="${s === 1 ? 'true' : 'false'}">${lab}</button>`;
    })
    .join('');

  const [svg, W] = flowSvg(d.name, d.flow);
  const notes = notesHtml(d.notes);
  const notesSection = notes
    ? `<section class="block" aria-labelledby="nt-h"><h2 class="h2" id="nt-h">小提醒</h2><div class="card notes">${notes}</div></section>`
    : '';

  const body = [
    `${photoHtml}<header class="hero card">`,
    `  <p class="zd-kicker">${pyEsc(d.cuis)}</p>`,
    `  <h1 class="dish-name">${pyEsc(d.name)}</h1>`,
    `  <p class="tagline">${tagline}</p>`,
    `  ${prep}`,
    `  <nav class="jump" aria-label="跳到">${jump}</nav>`,
    '</header>',
    '<section class="block" aria-labelledby="ing-h"><div class="h2-row"><h2 class="h2" id="ing-h">準備材料</h2><button type="button" class="zd-btn zd-btn--secondary conv-btn" id="btn-conv" aria-haspopup="dialog" aria-controls="conv-dialog">量匙換算</button></div>',
    `  <div class="scale" role="group" aria-label="要做幾人份"><span class="scale-k">份量</span>${scaleBtns}</div>`,
    '  <p class="zd-small scale-note">選幾人份會一起換算材料和採買量；火候和時間不變，份量變多時記得換大一點的鍋。公克數旁的「約…」是不用秤也能抓的目測量，<button type="button" class="linkish" data-open-conv>看量匙換算</button>。</p>',
    `  ${ingredientsHtml(d.ings)}`,
    '</section>',
    `${twoHtml(d.two)}`,
    `<section class="block" aria-labelledby="shop-h"><h2 class="h2" id="shop-h">採買</h2>${shoppingHtml(d.shop)}</section>`,
    '<section class="block" aria-labelledby="flow-h"><h2 class="h2" id="flow-h">流程圖：材料怎麼變成一道菜</h2>',
    '  <p class="lead">由上往下看。每個方塊是一個步驟（點方塊可以跳到那一步），線表示做好的東西交給下一步。<span class="legend"><span class="lg lg-step">主菜步驟</span><span class="lg lg-sub">醬料或配料（子食譜）</span></span></p>',
    `  <figure class="card flow"><p class="flow-hint">← 左右滑動看完整流程圖 →</p><div class="flow-scroll" style="--flow-min:${Math.trunc(W)}px">${svg}</div></figure>`,
    '</section>',
    '<section class="block" aria-labelledby="steps-h"><h2 class="h2" id="steps-h">做菜步驟：什麼先做、用哪口爐</h2>',
    '  <p class="lead steps-lead">做完一步就打勾，下一步會自動展開；點步驟名稱可以展開或收起。</p>',
    `  ${cookHtml(d)}`,
    '</section>',
    `${notesSection}`,
    `<section class="block" aria-labelledby="src-h"><h2 class="h2" id="src-h">參考食譜</h2><div class="card notes">${sourcesHtml(d.srcs)}<p class="zd-small">本頁做法整理自以上公開食譜，份量與時間已依家庭廚房調整。</p></div></section>`,
    `${alsoHtml(d.also)}${likeHtml(d.like)}`,
  ].join('\n');

  // 等同 Python 的 .strip()
  return body.trim();
}
