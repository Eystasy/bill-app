import { useEffect, useRef, useState } from 'react';
import { ImagePlus } from 'lucide-react';
import { compressAvatar } from '../core/image';
import { Avatar } from './Icon';
import { EmojiPicker, Overlay } from './Ui';

export interface ProfileModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  nameLabel?: string;
  initialName: string;
  initialAvatar: string | null;
  fallbackEmoji?: string;
  onClose: () => void;
  onSave: (name: string, avatar: string | null) => Promise<void>;
}

export function ProfileModal({
  open,
  title,
  subtitle,
  nameLabel = '名称',
  initialName,
  initialAvatar,
  fallbackEmoji = '🏡',
  onClose,
  onSave,
}: ProfileModalProps) {
  const [name, setName] = useState(initialName);
  const [avatar, setAvatar] = useState<string | null>(initialAvatar);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setName(initialName);
      setAvatar(initialAvatar);
      setError(null);
      setBusy(false);
    }
  }, [open, initialName, initialAvatar]);

  const pickFile = async (file: File | null | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('请选择 PNG / JPG / WebP 图片');
      return;
    }
    try {
      const dataUrl = await compressAvatar(file);
      setAvatar(dataUrl);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '图片处理失败');
    }
  };

  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError('名称不能为空');
      return;
    }
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSave(trimmed, avatar);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Overlay open={open} onClose={onClose} variant="dialog" className="profile-modal" dismissable={!busy}>
      <div className="dialog-head">
        <div>
          <h3 className="dialog-title">{title}</h3>
          {subtitle && <p className="dialog-sub">{subtitle}</p>}
        </div>
        <button type="button" className="icon-btn" aria-label="关闭" onClick={onClose} disabled={busy}>
          ✕
        </button>
      </div>

      <div className="profile-preview">
        <Avatar value={avatar} size={72} fallback={fallbackEmoji} ring />
        <div className="profile-preview-actions">
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="visually-hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              void pickFile(f);
            }}
          />
          <button type="button" className="btn btn-outline btn-sm" onClick={() => fileRef.current?.click()}>
            <ImagePlus size={15} /> 上传图片
          </button>
          {avatar && avatar.startsWith('data:') && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAvatar(null)}>
              移除图片
            </button>
          )}
        </div>
      </div>

      <label className="field">
        <span className="field-label">{nameLabel}</span>
        <input
          className="input"
          type="text"
          value={name}
          maxLength={20}
          placeholder={nameLabel}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submit();
          }}
        />
      </label>

      <div className="field">
        <span className="field-label">或选一个图标</span>
        <EmojiPicker value={avatar} onChange={(e) => setAvatar(e)} />
      </div>

      {error && <div className="form-error" role="alert">{error}</div>}

      <div className="confirm-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
          取消
        </button>
        <button type="button" className="btn btn-primary" onClick={() => void submit()} disabled={busy}>
          {busy ? '保存中…' : '保存'}
        </button>
      </div>
    </Overlay>
  );
}
