import type { Kind } from './types';

export interface CategorySeed {
  /** short key used only for seeding, never persisted as identity */
  key: string;
  name: string;
  icon: string;
  kind: Kind;
}

/** Order follows the reference screenshot (5 per row) then the suggested income list. */
export const DEFAULT_EXPENSE_CATEGORIES: CategorySeed[] = [
  { key: 'grocery', name: '买菜', icon: 'buy', kind: 'expense' },
  { key: 'child', name: '孩子', icon: 'child', kind: 'expense' },
  { key: 'utilities', name: '水电煤', icon: 'utilities', kind: 'expense' },
  { key: 'taxi', name: '打车', icon: 'taxi', kind: 'expense' },
  { key: 'takeout', name: '外卖', icon: 'takeout', kind: 'expense' },
  { key: 'daily', name: '日用', icon: 'daily', kind: 'expense' },
  { key: 'phone', name: '话费', icon: 'phone', kind: 'expense' },
  { key: 'snack', name: '小吃', icon: 'snack', kind: 'expense' },
  { key: 'treat', name: '零食', icon: 'treat', kind: 'expense' },
  { key: 'parking', name: '停车费', icon: 'parking', kind: 'expense' },
  { key: 'clothing', name: '服饰', icon: 'clothing', kind: 'expense' },
  { key: 'feast', name: '大餐', icon: 'feast', kind: 'expense' },
  { key: 'car', name: '汽车', icon: 'car', kind: 'expense' },
  { key: 'gift', name: '人情', icon: 'gift', kind: 'expense' },
  { key: 'medical', name: '医疗', icon: 'medical', kind: 'expense' },
  { key: 'mortgage', name: '房贷', icon: 'mortgage', kind: 'expense' },
  { key: 'fun', name: '娱乐', icon: 'entertainment', kind: 'expense' },
  { key: 'beauty', name: '美妆', icon: 'beauty', kind: 'expense' },
  { key: 'shopping', name: '网购', icon: 'shopping', kind: 'expense' },
];

export const DEFAULT_INCOME_CATEGORIES: CategorySeed[] = [
  { key: 'salary', name: '工资', icon: 'salary', kind: 'income' },
  { key: 'bonus', name: '奖金', icon: 'bonus', kind: 'income' },
  { key: 'invest', name: '理财', icon: 'invest', kind: 'income' },
  { key: 'redpacket', name: '红包', icon: 'redpacket', kind: 'income' },
  { key: 'reimburse', name: '报销', icon: 'reimburse', kind: 'income' },
  { key: 'parttime', name: '兼职', icon: 'parttime', kind: 'income' },
  { key: 'other', name: '其他', icon: 'other', kind: 'income' },
];

export const ALL_DEFAULT_CATEGORIES = [...DEFAULT_EXPENSE_CATEGORIES, ...DEFAULT_INCOME_CATEGORIES];

export interface IconPreset {
  key: string;
  label: string;
  /** Either a single glyph character or a built-in line icon key. */
  char?: string;
  line?: boolean;
}

/** Icons available in the category editor. `icon` values are persisted as-is. */
export const ICON_PRESETS: IconPreset[] = [
  { key: 'buy', label: '买', char: '买' },
  { key: 'child', label: '孩', char: '孩' },
  { key: 'utilities', label: '水电', line: true },
  { key: 'taxi', label: '打车', line: true },
  { key: 'takeout', label: '外卖', line: true },
  { key: 'daily', label: '日', char: '日' },
  { key: 'phone', label: '话费', line: true },
  { key: 'snack', label: '小', char: '小' },
  { key: 'treat', label: '零食', line: true },
  { key: 'parking', label: '停', char: '停' },
  { key: 'clothing', label: '服', char: '服' },
  { key: 'feast', label: '大餐', line: true },
  { key: 'car', label: '汽车', line: true },
  { key: 'gift', label: '人情', line: true },
  { key: 'medical', label: '医疗', line: true },
  { key: 'mortgage', label: '房贷', line: true },
  { key: 'entertainment', label: '娱乐', line: true },
  { key: 'beauty', label: '美妆', line: true },
  { key: 'shopping', label: '网购', line: true },
  { key: 'salary', label: '工资', line: true },
  { key: 'bonus', label: '奖金', line: true },
  { key: 'invest', label: '理财', line: true },
  { key: 'redpacket', label: '红', char: '红' },
  { key: 'reimburse', label: '报销', line: true },
  { key: 'parttime', label: '兼职', line: true },
  { key: 'other', label: '其他', line: true },
];

export function iconPreset(key: string): IconPreset | undefined {
  return ICON_PRESETS.find((p) => p.key === key);
}

/** Map OCR category names to default category icon keys. */
export const CATEGORY_ICON_BY_NAME: Record<string, string> = Object.fromEntries(
  ALL_DEFAULT_CATEGORIES.map((c) => [c.name, c.icon]),
);
