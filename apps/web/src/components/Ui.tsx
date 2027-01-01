import {
  useEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, X } from 'lucide-react';
import { useAppStore } from '../store/appStore';

// ---------------------------------------------------------------------------
// Overlay: bottom sheet on phones, centered dialog on desktop
// ---------------------------------------------------------------------------

export interface OverlayProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  /** 'sheet' forces bottom sheet, 'dialog' forces centered dialog, 'auto' follows viewport */
  variant?: 'auto' | 'sheet' | 'dialog';
  className?: string;
  labelledBy?: string;
  /** Disable closing on backdrop click (e.g. destructive flows) */
  dismissable?: boolean;
  style?: CSSProperties;
}

export function Overlay({ open, onClose, children, variant = 'auto', className = '', labelledBy, dismissable = true, style }: OverlayProps) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dismissable) {
        e.stopPropagation();
        closeRef.current();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, dismissable]);

  if (!open) return null;
  return createPortal(
    <div className="overlay-root" data-variant={variant}>
      <div
        className="overlay-backdrop"
        onClick={() => {
          if (dismissable) onClose();
        }}
      />
      <div
        className={`overlay-panel ${className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        style={style}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------------------
// Segmented control
// ---------------------------------------------------------------------------

export interface SegmentOption<T extends string> {
  value: T;
  label: ReactNode;
  ariaLabel?: string;
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  className = '',
  size = 'md',
}: {
  value: T;
  options: SegmentOption<T>[];
  onChange: (value: T) => void;
  className?: string;
  size?: 'sm' | 'md';
}) {
  return (
    <div className={`segmented seg-${size} ${className}`} role="tablist">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          role="tab"
          aria-selected={value === opt.value}
          aria-label={opt.ariaLabel}
          className={`segmented-item ${value === opt.value ? 'is-active' : ''}`}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

export function ToastHost() {
  const toasts = useAppStore((s) => s.toasts);
  const dismiss = useAppStore((s) => s.dismissToast);
  if (toasts.length === 0) return null;
  return createPortal(
    <div className="toast-host" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.tone}`} role="status">
          <span className="toast-text">{t.text}</span>
          {t.actionLabel && t.onAction && (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                t.onAction?.();
                dismiss(t.id);
              }}
            >
              {t.actionLabel}
            </button>
          )}
          <button type="button" className="toast-close" aria-label="关闭提示" onClick={() => dismiss(t.id)}>
            <X size={14} />
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------------------
// Confirm dialog
// ---------------------------------------------------------------------------

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = '确定',
  cancelLabel = '取消',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
  children,
}: {
  open: boolean;
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  return (
    <Overlay open={open} onClose={onCancel} variant="dialog" className="confirm-dialog" dismissable={!busy}>
      <h3 className="confirm-title">{title}</h3>
      {message && <div className="confirm-message">{message}</div>}
      {children}
      <div className="confirm-actions">
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>
          {cancelLabel}
        </button>
        <button
          type="button"
          className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
          onClick={onConfirm}
          disabled={busy}
        >
          {busy ? '处理中…' : confirmLabel}
        </button>
      </div>
    </Overlay>
  );
}

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------

export function EmptyState({
  icon,
  title,
  hint,
  action,
}: {
  icon?: ReactNode;
  title: string;
  hint?: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      {icon && <div className="empty-icon">{icon}</div>}
      <div className="empty-title">{title}</div>
      {hint && <div className="empty-hint">{hint}</div>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {error ? <span className="field-error">{error}</span> : hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`switch ${checked ? 'is-on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-knob" />
    </button>
  );
}

export function CheckMark({ checked }: { checked: boolean }) {
  return (
    <span className={`checkmark ${checked ? 'is-on' : ''}`} aria-hidden="true">
      {checked ? <Check size={14} strokeWidth={3} /> : null}
    </span>
  );
}

export const AVATAR_EMOJIS = [
  '🌿', '☕', '🏡', '🐱', '🐶', '🌻', '🍊', '🍋', '🐳', '🌸',
  '⭐️', '🌈', '🍀', '🎈', '🧸', '🍰', '🚗', '✈️', '📚', '💼',
  '🎵', '🧋', '🏠', '👨‍👩‍👧', '💑', '🪴', '☀️', '🌙', '🍎', '🐰',
];

export function EmojiPicker({ value, onChange }: { value: string | null; onChange: (emoji: string) => void }) {
  return (
    <div className="emoji-grid" role="listbox" aria-label="选择头像">
      {AVATAR_EMOJIS.map((e) => (
        <button
          key={e}
          type="button"
          role="option"
          aria-selected={value === e}
          className={`emoji-cell ${value === e ? 'is-active' : ''}`}
          onClick={() => onChange(e)}
        >
          {e}
        </button>
      ))}
    </div>
  );
}
