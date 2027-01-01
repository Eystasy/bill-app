import type { GroupRow, Ledger, Member } from '../core/types';
import { Avatar } from './Icon';
import { useAppStore } from '../store/appStore';

export interface LedgerCapsulesProps {
  value: string;
  onChange: (scope: string) => void;
  ledgers: Ledger[];
  group?: GroupRow;
  large?: boolean;
}

/**
 * Horizontal capsule switcher: 总账本 / 我 / 家人…
 * Reading someone else's ledger or the total ledger shows a "只读" badge at the
 * page level; recording always lands in the user's own ledger.
 */
export function LedgerCapsules({ value, onChange, ledgers, group, large = false }: LedgerCapsulesProps) {
  const userId = useAppStore((s) => s.user?.id ?? '');
  const members: Member[] = useAppStore((s) => s.members);
  const active = ledgers.filter((l) => !l.deleted);
  active.sort((a, b) => (a.owner_id === userId ? -1 : b.owner_id === userId ? 1 : a.name.localeCompare(b.name, 'zh-CN')));
  const memberName = (id: string) => members.find((m) => m.id === id)?.display_name || '成员';

  return (
    <div className={`capsules ${large ? 'capsules-lg' : ''}`} role="tablist" aria-label="切换账本">
      <button
        type="button"
        role="tab"
        aria-selected={value === 'total'}
        className={`capsule ${value === 'total' ? 'is-active' : ''}`}
        onClick={() => onChange('total')}
      >
        <Avatar value={group?.avatar ?? '🏡'} size={large ? 26 : 22} fallback="🏡" />
        <span>总账本</span>
      </button>
      {active.map((l) => {
        const mine = l.owner_id === userId;
        return (
          <button
            key={l.id}
            type="button"
            role="tab"
            aria-selected={value === l.id}
            className={`capsule ${value === l.id ? 'is-active' : ''}`}
            onClick={() => onChange(l.id)}
          >
            <Avatar value={l.avatar} size={large ? 26 : 22} fallback={mine ? '🌿' : '☕'} />
            <span>{mine ? '我' : memberName(l.owner_id)}</span>
          </button>
        );
      })}
    </div>
  );
}
