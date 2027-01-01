import { ALL_DEFAULT_CATEGORIES } from '../core/categories';
import { msAtLocalTime } from '../core/date';
import { DEMO_TODAY } from '../core/platform';
import type { Category, GroupRow, Kind, Ledger, Member, Txn } from '../core/types';
import { type BillDB, getMeta, setMeta } from './db';

export const DEMO_GROUP_ID = 'e0000000-0000-4000-8000-000000000001';
export const DEMO_ME_ID = 'd0000000-0000-4000-8000-000000000001';
export const DEMO_PARTNER_ID = 'd0000000-0000-4000-8000-000000000002';
export const DEMO_MY_LEDGER_ID = 'a1000000-0000-4000-8000-000000000001';
export const DEMO_PARTNER_LEDGER_ID = 'a1000000-0000-4000-8000-000000000002';
export const DEMO_SEED_VERSION = 4;

const CAT_ID = (i: number) => `c0000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const TXN_ID = (i: number) => `b1000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

export const DEMO_CATEGORY_IDS: Record<string, string> = Object.fromEntries(
  ALL_DEFAULT_CATEGORIES.map((c, i) => [c.name, CAT_ID(i + 1)]),
);

export const DEMO_ME: Member = {
  id: DEMO_ME_ID,
  username: 'linxia',
  display_name: '林夏',
  avatar: null,
  is_admin: 1,
  ledger_id: DEMO_MY_LEDGER_ID,
  ledger_name: '我的账本',
  ledger_avatar: '🌿',
  color: '#E56A64',
};

export const DEMO_PARTNER: Member = {
  id: DEMO_PARTNER_ID,
  username: 'zhouyu',
  display_name: '周屿',
  avatar: null,
  is_admin: 0,
  ledger_id: DEMO_PARTNER_LEDGER_ID,
  ledger_name: '周屿的账本',
  ledger_avatar: '☕',
  color: '#3D7BFF',
};

export const DEMO_MEMBERS: Member[] = [DEMO_ME, DEMO_PARTNER];

interface TxnSeed {
  day: string;
  time: string;
  ledger: 'me' | 'partner';
  kind: Kind;
  category: string;
  cents: number;
  note?: string;
  split?: 'both';
  source?: Txn['source'];
  deleted?: boolean;
}

const DEC = '2026-12';
const NOV = '2026-11';

const SEED_TXNS: TxnSeed[] = [
  // ------------------------------------------------------------------ Dec
  { day: `${DEC}-01`, time: '09:12', ledger: 'me', kind: 'expense', category: '买菜', cents: 6850, note: '永辉超市' },
  { day: `${DEC}-02`, time: '08:00', ledger: 'me', kind: 'expense', category: '房贷', cents: 420000, note: '12月房贷', split: 'both' },
  { day: `${DEC}-03`, time: '10:26', ledger: 'me', kind: 'expense', category: '水电煤', cents: 32640, note: '水电燃气', split: 'both' },
  { day: `${DEC}-03`, time: '12:18', ledger: 'partner', kind: 'expense', category: '外卖', cents: 4200, note: '工作日午餐' },
  { day: `${DEC}-04`, time: '19:40', ledger: 'me', kind: 'expense', category: '日用', cents: 8990, note: '纸巾和洗衣液' },
  { day: `${DEC}-05`, time: '09:00', ledger: 'me', kind: 'income', category: '工资', cents: 1800000, note: '12月工资' },
  { day: `${DEC}-05`, time: '09:05', ledger: 'partner', kind: 'income', category: '工资', cents: 1500000, note: '12月工资' },
  { day: `${DEC}-05`, time: '19:30', ledger: 'partner', kind: 'expense', category: '大餐', cents: 26800, note: '结婚纪念日晚餐' },
  { day: `${DEC}-06`, time: '11:20', ledger: 'me', kind: 'expense', category: '人情', cents: 20000, note: '同事婚礼礼金' },
  { day: `${DEC}-07`, time: '08:45', ledger: 'me', kind: 'expense', category: '打车', cents: 3150, note: '雨天上班' },
  { day: `${DEC}-08`, time: '16:10', ledger: 'partner', kind: 'expense', category: '汽车', cents: 35000, note: '保养和洗车', split: 'both' },
  { day: `${DEC}-09`, time: '10:00', ledger: 'me', kind: 'expense', category: '话费', cents: 9900, note: '手机充值' },
  { day: `${DEC}-10`, time: '20:15', ledger: 'partner', kind: 'expense', category: '服饰', cents: 39900, note: '冬季外套' },
  { day: `${DEC}-11`, time: '15:30', ledger: 'me', kind: 'expense', category: '医疗', cents: 15680, note: '感冒复诊买药', split: 'both' },
  { day: `${DEC}-12`, time: '09:30', ledger: 'partner', kind: 'income', category: '奖金', cents: 300000, note: '季度奖金' },
  { day: `${DEC}-12`, time: '17:50', ledger: 'partner', kind: 'expense', category: '买菜', cents: 9230, note: '盒马鲜生' },
  { day: `${DEC}-13`, time: '14:00', ledger: 'me', kind: 'expense', category: '娱乐', cents: 12800, note: '周末电影和桌游' },
  { day: `${DEC}-14`, time: '21:05', ledger: 'partner', kind: 'expense', category: '零食', cents: 3680, note: '水果和坚果' },
  { day: `${DEC}-15`, time: '13:20', ledger: 'partner', kind: 'expense', category: '停车费', cents: 2000, note: '商场停车' },
  { day: `${DEC}-15`, time: '21:30', ledger: 'partner', kind: 'expense', category: '零食', cents: 1990, note: '重复记了一笔', deleted: true },
  { day: `${DEC}-16`, time: '18:40', ledger: 'me', kind: 'expense', category: '孩子', cents: 45800, note: '绘本和冬装', split: 'both' },
  { day: `${DEC}-17`, time: '11:11', ledger: 'me', kind: 'expense', category: '网购', cents: 23900, note: '厨房收纳' },
  { day: `${DEC}-18`, time: '10:20', ledger: 'me', kind: 'income', category: '理财', cents: 42050, note: '基金分红' },
  { day: `${DEC}-18`, time: '16:05', ledger: 'partner', kind: 'expense', category: '小吃', cents: 2800, note: '牛肉面' },
  { day: `${DEC}-19`, time: '20:30', ledger: 'me', kind: 'expense', category: '美妆', cents: 18900, note: '面霜' },
  { day: `${DEC}-20`, time: '08:35', ledger: 'partner', kind: 'expense', category: '买菜', cents: 7640, note: '菜市场' },
  { day: `${DEC}-20`, time: '12:10', ledger: 'me', kind: 'expense', category: '外卖', cents: 5300, note: '轻食外卖' },

  // ------------------------------------------------------------------ Nov (closed month for comparison)
  { day: `${NOV}-02`, time: '08:00', ledger: 'me', kind: 'expense', category: '房贷', cents: 420000, note: '11月房贷', split: 'both' },
  { day: `${NOV}-03`, time: '10:20', ledger: 'me', kind: 'expense', category: '水电煤', cents: 28060, note: '水电燃气', split: 'both' },
  { day: `${NOV}-04`, time: '18:30', ledger: 'me', kind: 'expense', category: '买菜', cents: 8230 },
  { day: `${NOV}-05`, time: '09:00', ledger: 'me', kind: 'income', category: '工资', cents: 1800000, note: '11月工资' },
  { day: `${NOV}-05`, time: '09:05', ledger: 'partner', kind: 'income', category: '工资', cents: 1500000, note: '11月工资' },
  { day: `${NOV}-06`, time: '12:15', ledger: 'me', kind: 'expense', category: '外卖', cents: 4800 },
  { day: `${NOV}-07`, time: '08:50', ledger: 'me', kind: 'expense', category: '打车', cents: 2000 },
  { day: `${NOV}-08`, time: '19:00', ledger: 'partner', kind: 'expense', category: '大餐', cents: 52000, note: '朋友聚餐' },
  { day: `${NOV}-09`, time: '09:40', ledger: 'me', kind: 'expense', category: '话费', cents: 9900 },
  { day: `${NOV}-09`, time: '18:20', ledger: 'partner', kind: 'expense', category: '买菜', cents: 9560 },
  { day: `${NOV}-10`, time: '20:10', ledger: 'me', kind: 'expense', category: '日用', cents: 15000 },
  { day: `${NOV}-11`, time: '19:30', ledger: 'partner', kind: 'expense', category: '服饰', cents: 68000, note: '换季采购' },
  { day: `${NOV}-12`, time: '12:30', ledger: 'partner', kind: 'expense', category: '外卖', cents: 3600 },
  { day: `${NOV}-14`, time: '15:00', ledger: 'partner', kind: 'expense', category: '汽车', cents: 42000, note: '汽车保养', split: 'both' },
  { day: `${NOV}-15`, time: '19:20', ledger: 'me', kind: 'expense', category: '娱乐', cents: 26800, note: '演唱会门票' },
  { day: `${NOV}-16`, time: '18:00', ledger: 'me', kind: 'expense', category: '买菜', cents: 7120 },
  { day: `${NOV}-17`, time: '17:30', ledger: 'me', kind: 'expense', category: '孩子', cents: 30000, note: '兴趣班材料', split: 'both' },
  { day: `${NOV}-18`, time: '12:40', ledger: 'me', kind: 'expense', category: '外卖', cents: 6200 },
  { day: `${NOV}-19`, time: '11:00', ledger: 'me', kind: 'expense', category: '医疗', cents: 9000 },
  { day: `${NOV}-20`, time: '08:30', ledger: 'me', kind: 'expense', category: '打车', cents: 3150 },
  { day: `${NOV}-21`, time: '16:20', ledger: 'partner', kind: 'expense', category: '零食', cents: 2000 },
  { day: `${NOV}-22`, time: '13:00', ledger: 'me', kind: 'expense', category: '人情', cents: 10000 },
  { day: `${NOV}-23`, time: '18:15', ledger: 'partner', kind: 'expense', category: '买菜', cents: 8840 },
  { day: `${NOV}-24`, time: '12:25', ledger: 'partner', kind: 'expense', category: '外卖', cents: 5500 },
  { day: `${NOV}-25`, time: '14:10', ledger: 'partner', kind: 'expense', category: '停车费', cents: 1500 },
  { day: `${NOV}-26`, time: '21:00', ledger: 'me', kind: 'expense', category: '美妆', cents: 52000, note: '护肤品补货' },
  { day: `${NOV}-27`, time: '22:10', ledger: 'me', kind: 'expense', category: '网购', cents: 42000, note: '小家电' },
  { day: `${NOV}-28`, time: '15:40', ledger: 'partner', kind: 'expense', category: '小吃', cents: 3500 },
  { day: `${NOV}-29`, time: '10:30', ledger: 'me', kind: 'expense', category: '买菜', cents: 6350 },
  { day: `${NOV}-30`, time: '12:00', ledger: 'me', kind: 'expense', category: '人情', cents: 30000, note: '朋友乔迁' },
];

function timeParts(time: string): [number, number] {
  const [h, m] = time.split(':').map(Number);
  return [h || 0, m || 0];
}

export async function seedDemoData(db: BillDB): Promise<void> {
  const version = await getMeta<string>('demoSeedVersion', '');
  if (version === String(DEMO_SEED_VERSION) && (await db.txns.count()) > 0) {
    return;
  }

  // Clear and rebuild all local demo data inside a single transaction.
  await db.transaction('rw', [db.groups, db.ledgers, db.categories, db.txns, db.outbox, db.meta, db.conflicts, db.merchantRules], async () => {
    await Promise.all([
      db.groups.clear(),
      db.ledgers.clear(),
      db.categories.clear(),
      db.txns.clear(),
      db.outbox.clear(),
      db.conflicts.clear(),
      db.merchantRules.clear(),
    ]);

    let seq = 1;
    const group: GroupRow = { id: DEMO_GROUP_ID, name: '我们的小家', avatar: '🏡', rev: 1, seq: seq++, deleted: 0 };
    await db.groups.put(group);

    const ledgers: Ledger[] = [
      { id: DEMO_MY_LEDGER_ID, group_id: DEMO_GROUP_ID, owner_id: DEMO_ME_ID, name: '我的账本', avatar: '🌿', rev: 1, seq: seq++, deleted: 0 },
      { id: DEMO_PARTNER_LEDGER_ID, group_id: DEMO_GROUP_ID, owner_id: DEMO_PARTNER_ID, name: '周屿的账本', avatar: '☕', rev: 1, seq: seq++, deleted: 0 },
    ];
    await db.ledgers.bulkPut(ledgers);

    const categories: Category[] = ALL_DEFAULT_CATEGORIES.map((c, i) => ({
      id: CAT_ID(i + 1),
      group_id: DEMO_GROUP_ID,
      kind: c.kind,
      name: c.name,
      icon: c.icon,
      sort: ALL_DEFAULT_CATEGORIES.filter((x) => x.kind === c.kind).findIndex((x) => x.key === c.key),
      is_split: 0,
      archived: 0,
      rev: 1,
      seq: seq++,
      deleted: 0,
    }));
    await db.categories.bulkPut(categories);

    const txns: Txn[] = SEED_TXNS.map((s, i) => {
      const [h, m] = timeParts(s.time);
      const ledgerId = s.ledger === 'me' ? DEMO_MY_LEDGER_ID : DEMO_PARTNER_LEDGER_ID;
      const half = Math.floor(s.cents / 2);
      return {
        id: TXN_ID(i + 1),
        group_id: DEMO_GROUP_ID,
        ledger_id: ledgerId,
        kind: s.kind,
        amount_cents: s.cents,
        category_id: DEMO_CATEGORY_IDS[s.category],
        note: s.note ?? '',
        occurred_at: msAtLocalTime(s.day, h, m),
        day: s.day,
        source: s.source ?? 'manual',
        split: s.split === 'both' ? { [DEMO_ME_ID]: half, [DEMO_PARTNER_ID]: s.cents - half } : null,
        rev: 1,
        seq: seq++,
        deleted: s.deleted ? 1 : 0,
      };
    });
    await db.txns.bulkPut(txns);

    await db.meta.bulkPut([
      { key: 'members', value: DEMO_MEMBERS },
      { key: 'demoSeedVersion', value: String(DEMO_SEED_VERSION) },
      { key: 'cursor', value: seq - 1 },
      { key: 'settings', value: { openQuickOnLaunch: true } },
    ]);
  });
}

export const DEMO_TODAY_FIXED = DEMO_TODAY;
