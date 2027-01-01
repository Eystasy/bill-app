import type { ComponentType, CSSProperties } from 'react';
import {
  Bike,
  CarTaxiFront,
  Carrot,
  ChefHat,
  HandCoins,
  Soup,
  SprayCan,
  SquareParking,
  Award,
  Baby,
  Briefcase,
  Candy,
  Car,
  Circle,
  Cookie,
  Droplet,
  Gamepad2,
  Gift,
  HeartPulse,
  House,
  MapPin,
  Receipt,
  Shirt,
  ShoppingBag,
  ShoppingCart,
  Smartphone,
  Sparkles,
  TrendingUp,
  Utensils,
  Wallet,
  Zap,
  type LucideProps,
} from 'lucide-react';
import { iconPreset } from '../core/categories';

const LINE_ICONS: Record<string, ComponentType<LucideProps>> = {
  buy: Carrot,
  child: Baby,
  utilities: Zap,
  taxi: CarTaxiFront,
  takeout: Bike,
  daily: SprayCan,
  phone: Smartphone,
  snack: Soup,
  treat: Candy,
  parking: SquareParking,
  clothing: Shirt,
  feast: ChefHat,
  car: Car,
  gift: Gift,
  medical: HeartPulse,
  mortgage: House,
  entertainment: Gamepad2,
  beauty: Sparkles,
  shopping: ShoppingBag,
  salary: Wallet,
  bonus: Award,
  invest: TrendingUp,
  redpacket: HandCoins,
  reimburse: Receipt,
  parttime: Briefcase,
  other: Circle,
};

const CHAR_BY_KEY: Record<string, string> = {
  buy: '买',
  child: '孩',
  daily: '日',
  snack: '小',
  parking: '停',
  clothing: '服',
  redpacket: '红',
};

const FALLBACK_CHAR: Record<string, string> = {
  buy: '买',
  child: '孩',
  daily: '日',
  snack: '零',
  parking: '停',
  clothing: '服',
  redpacket: '红',
  utilities: '水',
  taxi: '车',
  takeout: '餐',
  phone: '话',
  gift: '礼',
  medical: '医',
  mortgage: '房',
  shopping: '购',
  salary: '薪',
};

export interface CategoryIconProps {
  icon: string | null | undefined;
  name?: string;
  size?: number;
  active?: boolean;
  tone?: 'expense' | 'income' | 'neutral';
  className?: string;
  style?: CSSProperties;
}

/** Circular category glyph: single character or a thin line icon. */
export function CategoryIcon({
  icon,
  name,
  size = 44,
  active = false,
  tone = 'expense',
  className = '',
  style,
}: CategoryIconProps) {
  const preset = icon ? iconPreset(icon) : undefined;
  const key = iconPreset(icon ?? '')?.key;
  const char = (key && CHAR_BY_KEY[key]) || (preset?.char ?? '');
  const Line = key ? LINE_ICONS[key] : undefined;
  const useLine = !!Line;
  const shownChar = char || (name ? name.slice(0, 1) : '') || FALLBACK_CHAR[key ?? ''] || '记';
  const px = Math.round(size * 0.52);
  // 同一分类固定同一色相
  const HUES = [14, 36, 160, 190, 214, 250, 292, 338];
  const hue = HUES[[...(name || icon || '')].reduce((n, c) => n + c.charCodeAt(0), 0) % HUES.length];
  return (
    <span
      className={`cat-glyph ${active ? 'is-active' : ''} tone-${tone} ${className}`}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.42), '--h': hue, ...style } as CSSProperties}
      aria-hidden="true"
    >
      {useLine && Line ? (
        <Line size={px} strokeWidth={active ? 2.3 : 2} />
      ) : (
        <span className="cat-glyph-char">{shownChar}</span>
      )}
    </span>
  );
}

/** Emoji / image avatar used for ledgers, groups and members. */
export function Avatar({
  value,
  size = 36,
  fallback = '🙂',
  className = '',
  ring = false,
}: {
  value?: string | null;
  size?: number;
  fallback?: string;
  className?: string;
  ring?: boolean;
}) {
  const isImage = !!value && (value.startsWith('data:image/') || /^https?:\/\//.test(value));
  if (isImage) {
    return (
      <img
        src={value ?? undefined}
        alt=""
        className={`avatar avatar-img ${ring ? 'is-ring' : ''} ${className}`}
        style={{ width: size, height: size }}
      />
    );
  }
  const text = value && value.length <= 8 ? value : fallback;
  return (
    <span
      className={`avatar ${ring ? 'is-ring' : ''} ${className}`}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.52) }}
      aria-hidden="true"
    >
      {text}
    </span>
  );
}

export function Spinner({ size = 18, className = '' }: { size?: number; className?: string }) {
  return <span className={`spinner ${className}`} style={{ width: size, height: size }} aria-label="加载中" />;
}

export { Droplet };
