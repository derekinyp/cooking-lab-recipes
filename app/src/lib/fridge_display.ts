/**
 * 清冰箱顯示層轉換與舊名稱相容模組（不修改 vocab/ 與 D1 原始 fridge_data）：
 * 1) 將 fridge_data 中的分類學詞彙對齊「料理學 › 二、基礎構成」（/explore/basics）代表食材：
 *    - 「頭足類」→「中卷」（保留原頭足類 cv 涵蓋範圍，併入原中卷別名並補上 頭足類／花枝／魷魚，去除重複中卷項目）
 *    - 「貝類」→「蚵仔」（指向既有具體「蚵仔」項目並補上別名 貝類，保留蚵仔專屬配對且不與既有蛤蜊衝突）
 *    - 「菇類」→「冬菇」（保留原菇類 cv 涵蓋範圍以確保點擊可配對到菜，併入原冬菇並補上 菇類／乾香菇／花菇／鮮菇）
 * 2) 排除禁收詞（甲魚、蛙類、蟲類），並維持 entries 唯一名稱與 quick 索引完整對應。
 * 3) 提供舊名稱（頭足類／貝類／菇類）→ 新名稱正規化函式，確保既有 D1 fridge_items、API 讀寫與前端比對無縫相容。
 */

export interface FridgeEntry {
  n: string;
  a: string[];
  cv: string[];
  p: number;
}

export interface FridgeDataLike {
  con?: Array<{ k: string; n: string }>;
  needs?: Record<string, { c: string[]; l: string }>;
  entries?: FridgeEntry[];
  quick?: number[];
  quickGroups?: Array<{ label: string; items: number[] }>;
  dishes?: Array<{ s: string; n: string; N: string[]; r?: string; m?: string }>;
}

export const HIDDEN_FRIDGE_NAME = /甲魚|鱉|青蛙|田雞|蛙|蟲|蛹|蟬|蠶|蟋蟀|蝗/;

export const FRIDGE_LEGACY_NAME_MAP: Record<string, string> = {
  頭足類: '中卷',
  貝類: '蚵仔',
  菇類: '冬菇',
};

interface RenameRule {
  targetName: string;
  /** 'keep_group_cv'：保留原分類項目的 cv，合併同名具體項目；'redirect_to_concrete'：改指向既有具體項目並移除分類項目 */
  mode: 'keep_group_cv' | 'redirect_to_concrete';
  extraAliases: string[];
}

const TAXONOMY_RULES: Record<string, RenameRule> = {
  頭足類: {
    targetName: '中卷',
    mode: 'keep_group_cv',
    extraAliases: ['頭足類', '透抽', '小卷', '軟絲', '花枝', '魷魚'],
  },
  貝類: {
    targetName: '蚵仔',
    mode: 'redirect_to_concrete',
    extraAliases: ['貝類', '鮮蚵', '牡蠣'],
  },
  菇類: {
    targetName: '冬菇',
    mode: 'keep_group_cv',
    extraAliases: ['菇類', '乾香菇', '花菇', '鮮菇'],
  },
};

const QUICK_GROUPS: Array<{ label: string; names: string[] }> = [
  { label: '肉品', names: ['五花肉', '牛肉', '豬絞肉', '培根片', '雞肉', '雞腿', '火腿', '雞胸肉', '香腸', '豬肉'] },
  { label: '海鮮', names: ['蝦', '蛤蜊', '中卷', '蚵仔', '白肉魚片', '鱔魚清肉', '黃魚', '貽貝'] },
  { label: '豆製品', names: ['板豆腐', '豆干', '豆腐皮', '嫩豆腐', '豆腐', '炸豆包'] },
  { label: '其他常用', names: ['雞蛋', '馬鈴薯', '番茄', '大白菜', '冬菇', '米', '麵條', '義大利麵'] },
];

export function normalizeFridgeName(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  return FRIDGE_LEGACY_NAME_MAP[s] || s;
}

export function normalizeFridgeNames(rawList: unknown): string[] {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawList) {
    const nm = normalizeFridgeName(String(item ?? ''));
    if (!nm || seen.has(nm)) continue;
    seen.add(nm);
    out.push(nm);
  }
  return out;
}

function dedupeStrings(list: string[], exclude?: string): string[] {
  const seen = new Set<string>();
  if (exclude) seen.add(exclude);
  const out: string[] = [];
  for (const raw of list) {
    const s = String(raw || '').trim();
    if (!s || seen.has(s) || HIDDEN_FRIDGE_NAME.test(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

export function transformFridgeData<T extends FridgeDataLike>(raw: T): T {
  if (!raw || !Array.isArray(raw.entries)) return raw;

  const srcEntries = raw.entries;
  // 建立名稱 → 原始索引（未改名前）供合併查詢
  const concreteIdxByName = new Map<string, number>();
  srcEntries.forEach((e, idx) => {
    if (e && e.n && !concreteIdxByName.has(e.n)) concreteIdxByName.set(e.n, idx);
  });

  // 追蹤哪些原始索引要被移除並改指向另一個原始索引
  const redirectOldIdx = new Map<number, number>();
  const dropOldIdx = new Set<number>();
  const clonedEntries: Array<FridgeEntry | null> = srcEntries.map((e) => {
    if (!e || !e.n || HIDDEN_FRIDGE_NAME.test(e.n)) return null;
    return {
      n: e.n,
      a: dedupeStrings(Array.isArray(e.a) ? e.a : [], e.n),
      cv: Array.isArray(e.cv) ? Array.from(new Set(e.cv)) : [],
      p: typeof e.p === 'number' ? e.p : 0,
    };
  });

  for (let idx = 0; idx < srcEntries.length; idx++) {
    const orig = srcEntries[idx];
    if (!orig || !orig.n) continue;
    const rule = TAXONOMY_RULES[orig.n];
    if (!rule) continue;

    const existingConcreteIdx = concreteIdxByName.get(rule.targetName);
    const hasConcrete = existingConcreteIdx !== undefined && existingConcreteIdx !== idx && clonedEntries[existingConcreteIdx] !== null;

    if (rule.mode === 'redirect_to_concrete' && hasConcrete) {
      const target = clonedEntries[existingConcreteIdx]!;
      target.a = dedupeStrings([...target.a, ...rule.extraAliases], target.n);
      dropOldIdx.add(idx);
      redirectOldIdx.set(idx, existingConcreteIdx);
      clonedEntries[idx] = null;
    } else {
      const cur = clonedEntries[idx];
      if (!cur) continue;
      cur.n = rule.targetName;
      let mergedAliases = [...cur.a, ...rule.extraAliases];
      if (hasConcrete) {
        const concrete = clonedEntries[existingConcreteIdx]!;
        mergedAliases = [...concrete.a, ...mergedAliases];
        cur.cv = Array.from(new Set([...cur.cv, ...concrete.cv]));
        cur.p = Math.max(cur.p, concrete.p);
        dropOldIdx.add(existingConcreteIdx);
        redirectOldIdx.set(existingConcreteIdx, idx);
        clonedEntries[existingConcreteIdx] = null;
      }
      cur.a = dedupeStrings(mergedAliases, cur.n);
    }
  }

  // 重建緊密 entries 陣列並記錄 oldIdx → newIdx（同時防止任何殘留同名重複）
  const newEntries: FridgeEntry[] = [];
  const oldToNew = new Map<number, number>();
  const newIdxByName = new Map<string, number>();

  for (let oldIdx = 0; oldIdx < clonedEntries.length; oldIdx++) {
    if (dropOldIdx.has(oldIdx)) continue;
    const e = clonedEntries[oldIdx];
    if (!e) continue;
    const existingNew = newIdxByName.get(e.n);
    if (existingNew !== undefined) {
      const target = newEntries[existingNew];
      target.a = dedupeStrings([...target.a, ...e.a], target.n);
      target.cv = Array.from(new Set([...target.cv, ...e.cv]));
      target.p = Math.max(target.p, e.p);
      oldToNew.set(oldIdx, existingNew);
      continue;
    }
    const nextIdx = newEntries.length;
    newEntries.push(e);
    newIdxByName.set(e.n, nextIdx);
    oldToNew.set(oldIdx, nextIdx);
  }

  const resolveNewIdx = (oldIdx: number): number | undefined => {
    let cur = oldIdx;
    const visited = new Set<number>();
    while (redirectOldIdx.has(cur) && !visited.has(cur)) {
      visited.add(cur);
      cur = redirectOldIdx.get(cur)!;
    }
    return oldToNew.get(cur);
  };

  let newQuick: number[] | undefined = raw.quick;
  if (Array.isArray(raw.quick)) {
    const seenQuick = new Set<number>();
    newQuick = [];
    for (const oldIdx of raw.quick) {
      const mapped = resolveNewIdx(oldIdx);
      if (mapped === undefined || seenQuick.has(mapped)) continue;
      seenQuick.add(mapped);
      newQuick.push(mapped);
    }
  }

  const quickGroups = QUICK_GROUPS.map(({ label, names }) => ({
    label,
    items: names
      .map((name) => ({ name, idx: newIdxByName.get(name) }))
      .filter((x): x is { name: string; idx: number } => x.idx !== undefined)
      .map(({ name, idx }) => ({ name, idx, count: (raw.dishes || []).reduce((count, dish) => {
        const need = new Set((dish.N || []).flatMap((key) => raw.needs?.[key]?.c || []));
        return count + (newEntries[idx].cv.some((key) => need.has(key)) ? 1 : 0);
      }, 0) }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-Hant'))
      .map(({ idx }) => idx),
  })).map((g) => ({ label: g.label, items: g.items }));
  const groupedQuick = quickGroups.flatMap((g) => g.items);

  return {
    ...raw,
    entries: newEntries,
    quick: groupedQuick,
    quickGroups,
  };
}
