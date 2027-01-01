import { isValidDay, pad2 } from './date';

export const OCR_CATEGORY_KEYWORDS: Record<string, string[]> = {
  外卖: ['美团外卖', '饿了么', '外卖'],
  打车: ['滴滴', '高德打车', 'T3出行', '出租车', '打车'],
  话费: ['中国移动', '中国联通', '中国电信', '话费'],
  水电煤: ['电费', '水费', '燃气', '天然气', '国家电网', '水电'],
  停车费: ['停车', '停车费'],
  汽车: ['加油', '中石化', '中石油', '中国石化', '中国石油'],
  买菜: ['菜市场', '生鲜', '盒马', '叮咚', '永辉', '买菜', '蔬菜'],
  网购: ['淘宝', '天猫', '京东', '拼多多', '网购'],
  医疗: ['医院', '药房', '药店', '诊所', '挂号'],
  大餐: ['火锅', '烤肉', '餐厅', '饭店', '大餐'],
  娱乐: ['电影', '影城', 'KTV', '游戏', '娱乐'],
  零食: ['零食', '良品铺子', '零食很忙'],
  小吃: ['小吃', '沙县', '兰州拉面', '麻辣烫', '早餐'],
  美妆: ['美妆', '屈臣氏', '丝芙兰', '化妆品'],
  服饰: ['优衣库', '服饰', '服装', '鞋'],
  孩子: ['母婴', '孩子', '儿童', '奶粉', '幼儿园'],
  日用: ['超市', '日用', '便利店', '名创优品'],
  房贷: ['房贷', '按揭', '住房贷款'],
  人情: ['礼金', '份子', '红包', '礼品'],
};

const PAY_LABEL =
  /(?:实付款?|支付金额|付款金额|合计|实收|总计|应付|订单金额|消费金额|交易金额)/;
const EXCLUDE_LINE = /(?:优惠|原价|余额|找零|折扣|立减|抵扣|积分|手续费|已省|红包)/;
const STOP_MERCHANT = /(?:账单|支付|明细|交易|时间|订单|合计|金额|收款|付款|微信|支付宝|美团|收银|凭证|详情)/;

export interface ParsedBill {
  cents: number | null;
  candidates: number[];
  day: string | null;
  merchant: string;
  categoryName: string | null;
  rawText: string;
}

function moneyFromMatch(s: string): number | null {
  const cleaned = s.replace(/[,¥￥\s]/g, '');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(cleaned)) return null;
  const [int, frac = ''] = cleaned.split('.');
  const cents = Number(int) * 100 + Number((frac + '00').slice(0, 2));
  return cents > 0 && Number.isSafeInteger(cents) ? cents : null;
}

/** Extract currency-like numbers from one line (must have ¥ or two decimals). */
function amountsIn(line: string): number[] {
  const out: number[] = [];
  const re = /(?:[¥￥]\s*([\d,]+(?:\.\d{1,2})?))|(?:(-\s*[¥￥]?\s*([\d,]+\.\d{2})))|(?:()([\d,]+\.\d{2}))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    const raw = m[1] ?? m[3] ?? m[5];
    if (!raw) continue;
    // Do not treat dates or times like 2026.12 or 12.30 as amounts unless ¥/minus was present.
    if (!m[1] && !m[3]) {
      const before = line.slice(Math.max(0, m.index - 1), m.index);
      const after = line.slice(m.index + m[0].length, m.index + m[0].length + 1);
      if (before === '-' || after === '%' || after === '折') continue;
    }
    const c = moneyFromMatch(raw);
    if (c) out.push(c);
  }
  return out;
}

function cleanMerchant(raw: string): string {
  return raw
    .replace(/[¥￥]\s*[\d,]+(?:\.\d+)?/g, '')
    .replace(/^[：:\s\-·]+|[：:\s\-·]+$/g, '')
    .trim()
    .slice(0, 40);
}

/**
 * Parse OCR text lines into a bill draft. This never writes anything: the
 * confirmation page must be reviewed by a human before a transaction is saved.
 */
/** 微信两类页面（账单详情 / 支付成功）：取对方名称和主金额 */
const BIG_AMOUNT_LINE = /^-?\s*[¥￥]?\s*(\d[\d,]*\.\d{2})$/;
const NOT_NAME = /^(?:[×xX<>]|\d{1,2}:\d{2}.*|.*支付成功|全部账单|当前状态|完成)$/;

function payee(lines: string[]): { name: string; cents: number | null } {
  const norm = lines.map((l) => l.replace(/[−–—－]/g, '-').trim());
  const at = norm.findIndex((l) => BIG_AMOUNT_LINE.test(l));
  const cents = at < 0 ? null : moneyFromMatch(BIG_AMOUNT_LINE.exec(norm[at])![1]);
  const strip = (s: string) => s.replace(/\s*[（(]\s*\*+[^）)]*[）)]?/g, '').replace(/[>›\s]+$/g, '').trim().slice(0, 40);
  for (let i = 0; i < norm.length; i++) {
    const m = /^(?:商户简称|商户全称|收款方|收款人)\s*[：:]?\s*(.*)$/.exec(norm[i]);
    const name = m ? strip(m[1] || norm[i + 1] || '') : '';
    if (name) return { name, cents };
  }
  for (let i = at - 1; i >= 0; i--) {
    const name = strip(norm[i]);
    if (name.length >= 2 && !NOT_NAME.test(name)) return { name, cents };
  }
  return { name: '', cents };
}

export function parseBill(lines: string[], learned: Record<string, string> = {}): ParsedBill {
  const clean = lines.map((l) => l.replace(/\u00a0/g, ' ').trim()).filter(Boolean);
  const text = clean.join('\n').replace(/￥/g, '¥');

  const prioritized: number[] = [];
  const negatives: number[] = [];
  const others: number[] = [];

  for (let i = 0; i < clean.length; i++) {
    const line = clean[i];
    if (EXCLUDE_LINE.test(line)) continue;
    const same = amountsIn(line);
    if (PAY_LABEL.test(line)) {
      if (same.length) prioritized.push(...same);
      else {
        // amount might be on the following line
        let j = i + 1;
        while (j < clean.length && j <= i + 2) {
          if (EXCLUDE_LINE.test(clean[j])) break;
          const next = amountsIn(clean[j]);
          if (next.length) {
            prioritized.push(...next);
            break;
          }
          if (clean[j].length > 16 && !/[¥￥\d]/.test(clean[j])) break;
          j++;
        }
      }
    }
    if (/^\s*[-−]\s*[¥￥]?\s*\d/.test(line)) negatives.push(...same);
    else others.push(...same);
  }

  const candidates: number[] = [];
  for (const c of [...prioritized, ...negatives, ...others]) {
    if (!candidates.includes(c)) candidates.push(c);
  }

  let day: string | null = null;
  const dm = /(20\d{2})\s*[-年/.]\s*(\d{1,2})\s*[-月/.]\s*(\d{1,2})/.exec(text);
  if (dm) {
    const candidate = `${dm[1]}-${pad2(Number(dm[2]))}-${pad2(Number(dm[3]))}`;
    if (isValidDay(candidate)) day = candidate;
  }

  const main = payee(clean);
  if (main.cents) {
    const k = candidates.indexOf(main.cents);
    if (k >= 0) candidates.splice(k, 1);
    candidates.unshift(main.cents);
  }

  let merchant = main.name;
  const mm = /(?:商户全称|商户名称|收款方|收款人|商品说明|商品名称|商品|付款给|向)\s*[：:]?\s*([^\n]+)/.exec(text);
  if (!merchant && mm) merchant = cleanMerchant(mm[1]);
  if (!merchant) {
    for (const line of clean) {
      if (STOP_MERCHANT.test(line)) continue;
      if (/[\d¥￥]/.test(line)) continue;
      if (line.length >= 2 && line.length <= 20 && /^[\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9·&\-（）() ]+$/.test(line)) {
        merchant = cleanMerchant(line);
        break;
      }
    }
  }

  let categoryName: string | null = null;
  const learnedEntries = Object.entries(learned).sort((a, b) => b[0].length - a[0].length);
  for (const [key, value] of learnedEntries) {
    if (key && text.includes(key)) {
      categoryName = value;
      break;
    }
  }
  if (!categoryName) {
    for (const [name, keys] of Object.entries(OCR_CATEGORY_KEYWORDS)) {
      if (keys.some((k) => text.includes(k))) {
        categoryName = name;
        break;
      }
    }
  }

  return {
    cents: candidates[0] ?? null,
    candidates,
    day,
    merchant,
    categoryName,
    rawText: text,
  };
}

/** Pick candidates when a user overrides the amount on the confirmation page. */
export function candidateLabel(cents: number): string {
  return `¥${(cents / 100).toFixed(2)}`;
}
