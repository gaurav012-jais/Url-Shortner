import React, { useState, useEffect } from 'react';
import { UrlItem, UpdateUrlPayload } from '../types';

interface EditLinkModalProps {
  url: UrlItem | null;
  onClose: () => void;
  onSave: (id: string, payload: UpdateUrlPayload) => Promise<void>;
}

export const EditLinkModal: React.FC<EditLinkModalProps> = ({ url, onClose, onSave }) => {
  const [originalUrl, setOriginalUrl] = useState('');
  const [title, setTitle] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [maxClicks, setMaxClicks] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [removePassword, setRemovePassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!url) return;
    setOriginalUrl(url.original_url || '');
    setTitle(url.title || '');
    setTagsText((url.tags || []).join(', '));
    setMaxClicks(url.max_clicks ? String(url.max_clicks) : '');
    setExpiresAt(url.expires_at ? new Date(url.expires_at).toISOString().slice(0, 16) : '');
    setNewPassword('');
    setRemovePassword(false);
    setError(null);
  }, [url]);

  if (!url) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const payload: UpdateUrlPayload = {
      original_url: originalUrl.trim(),
      title: title.trim() || null,
      tags: tagsText
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
      max_clicks: maxClicks.trim() ? parseInt(maxClicks.trim(), 10) : null,
      expires_at: expiresAt.trim() ? new Date(expiresAt.trim()).toISOString() : null,
    };

    if (removePassword) {
      payload.remove_password = true;
    } else if (newPassword.trim()) {
      payload.password = newPassword.trim();
    }

    try {
      setSaving(true);
      await onSave(url.id, payload);
      onClose();
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || 'Failed to update link.';
      setError(Array.isArray(msg) ? msg.join(', ') : msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fade-in">
      <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-2xl max-w-lg w-full p-6 shadow-2xl relative">
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 right-4 p-1.5 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container transition"
          aria-label="Close edit modal"
        >
          <span className="material-symbols-outlined text-[20px]">close</span>
        </button>

        <div className="flex items-center gap-2 mb-4">
          <div className="p-2 rounded-xl bg-primary/10 text-primary">
            <span className="material-symbols-outlined text-[20px]">edit</span>
          </div>
          <div>
            <h3 className="font-bold text-base text-on-surface">Edit Short Link</h3>
            <p className="text-xs font-code text-primary font-semibold">/{url.short_code}</p>
          </div>
        </div>

        {error && (
          <div className="mb-4 p-2.5 rounded-xl bg-error-container/20 border border-error/30 text-error text-xs font-medium">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
          <div>
            <label className="block font-semibold text-on-surface mb-1">Destination URL</label>
            <input
              type="url"
              required
              value={originalUrl}
              onChange={(e) => setOriginalUrl(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-surface-container-low border border-outline-variant/30 font-code text-on-surface outline-none focus:border-primary"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-on-surface mb-1">Title</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Optional internal label"
                className="w-full px-3 py-2 rounded-xl bg-surface-container-low border border-outline-variant/30 text-on-surface outline-none focus:border-primary"
              />
            </div>
            <div>
              <label className="block font-semibold text-on-surface mb-1">Tags (comma-separated)</label>
              <input
                type="text"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="marketing, launch"
                className="w-full px-3 py-2 rounded-xl bg-surface-container-low border border-outline-variant/30 text-on-surface outline-none focus:border-primary"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-on-surface mb-1">Max Clicks</label>
              <input
                type="number"
                min={1}
                value={maxClicks}
                onChange={(e) => setMaxClicks(e.target.value)}
                placeholder="Unlimited"
                className="w-full px-3 py-2 rounded-xl bg-surface-container-low border border-outline-variant/30 font-code text-on-surface outline-none focus:border-primary"
              />
            </div>
            <div>
              <label className="block font-semibold text-on-surface mb-1">Expiration Date</label>
              <input
                type="datetime-local"
                value={expiresAt}
                onChange={(e) => setExpiresAt(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-surface-container-low border border-outline-variant/30 font-code text-on-surface outline-none focus:border-primary"
              />
            </div>
          </div>

          <div className="p-3 rounded-xl bg-surface-container-low border border-outline-variant/20 space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-on-surface">Passcode Protection</span>
              {url.has_password && (
                <label className="flex items-center gap-1.5 cursor-pointer text-[11px] text-error font-semibold">
                  <input
                    type="checkbox"
                    checked={removePassword}
                    onChange={(e) => setRemovePassword(e.target.checked)}
                    className="accent-error"
                  />
                  <span>Remove existing passcode</span>
                </label>
              )}
            </div>
            {!removePassword && (
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder={url.has_password ? 'Enter new passcode to replace' : 'Optional passcode'}
                className="w-full px-3 py-2 rounded-lg bg-surface-container-lowest border border-outline-variant/30 text-on-surface outline-none focus:border-primary"
              />
            )}
          </div>

          <div className="flex items-center gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-2.5 rounded-xl bg-surface-container hover:bg-surface-container-high text-on-surface font-semibold transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex-1 py-2.5 rounded-xl bg-primary hover:bg-primary-container text-on-primary font-bold transition shadow-sm disabled:opacity-60"
            >
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
