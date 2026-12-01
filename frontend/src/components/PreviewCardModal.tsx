import React from 'react';
import { X, ExternalLink, ShieldCheck, MousePointerClick, Lock } from 'lucide-react';
import { UrlItem } from '../types';

interface PreviewCardModalProps {
  url: UrlItem | null;
  loading?: boolean;
  error?: string | null;
  onClose: () => void;
}

export const PreviewCardModal: React.FC<PreviewCardModalProps> = ({
  url,
  loading = false,
  error = null,
  onClose,
}) => {
  if (!url && !loading && !error) return null;

  const isLockedPreview = Boolean(url?.has_password && !url?.original_url);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fade-in">
      <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-3xl max-w-lg w-full p-6 sm:p-8 shadow-2xl relative">
        <button
          onClick={onClose}
          className="absolute top-5 right-5 p-1.5 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container transition"
          aria-label="Close preview"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center space-x-2 text-xs font-semibold uppercase tracking-wider text-primary mb-2">
          <ShieldCheck className="w-4 h-4" />
          <span>Link Verification &amp; Preview</span>
        </div>

        {loading ? (
          <div className="py-12 flex flex-col items-center justify-center gap-3 text-on-surface-variant text-xs">
            <div className="w-7 h-7 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            <span>Verifying destination metadata...</span>
          </div>
        ) : error ? (
          <div className="py-6 space-y-4">
            <p className="text-sm font-semibold text-error">{error}</p>
            <button
              onClick={onClose}
              className="w-full py-2.5 px-4 rounded-xl bg-surface-container hover:bg-surface-container-high text-on-surface font-semibold text-xs transition"
            >
              Close
            </button>
          </div>
        ) : url ? (
          <>
            <h3 className="text-xl font-bold text-on-surface mb-1">
              {isLockedPreview ? 'Passcode-Protected Link' : url.title || 'Target Destination'}
            </h3>
            <p className="text-xs text-on-surface-variant mb-6">
              {isLockedPreview
                ? 'Destination details are hidden until you enter the link passcode.'
                : 'This preview screen lets you verify the actual destination before navigating.'}
            </p>

            {/* Destination Details Box */}
            <div className="p-4 rounded-2xl bg-surface-container-low border border-outline-variant/30 space-y-4 mb-6">
              <div>
                <span className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">
                  Short Code &amp; URL
                </span>
                <div className="text-sm font-code text-primary font-bold mt-0.5 break-all">
                  {url.short_url}
                </div>
              </div>

              <div>
                <span className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">
                  Full Destination URL
                </span>
                {isLockedPreview ? (
                  <div className="text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 p-3 rounded-xl border border-amber-500/30 mt-1 flex items-center gap-2 font-medium">
                    <Lock className="w-4 h-4 shrink-0" />
                    <span>Protected link — unlock with passcode to reveal destination.</span>
                  </div>
                ) : (
                  <div className="text-xs text-on-surface break-all bg-surface-container-lowest p-3 rounded-xl border border-outline-variant/30 mt-1 font-code">
                    {url.original_url}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3 pt-2 border-t border-outline-variant/20">
                <div>
                  <span className="text-[11px] text-on-surface-variant block">Total Clicks</span>
                  <span className="text-sm font-bold text-on-surface flex items-center space-x-1 mt-0.5">
                    <MousePointerClick className="w-3.5 h-3.5 text-primary" />
                    <span>{url.clicks_count}</span>
                  </span>
                </div>

                <div>
                  <span className="text-[11px] text-on-surface-variant block">Status</span>
                  <span className="text-xs font-semibold mt-1 inline-block">
                    {url.is_expired ? (
                      <span className="text-amber-600 dark:text-amber-400">Expired</span>
                    ) : !url.is_active ? (
                      <span className="text-error">Disabled</span>
                    ) : (
                      <span className="text-tertiary">Active &amp; Ready</span>
                    )}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex items-center space-x-3">
              <button
                onClick={onClose}
                className="flex-1 py-3 px-4 rounded-xl bg-surface-container hover:bg-surface-container-high text-on-surface font-semibold text-xs transition"
              >
                Close Preview
              </button>

              <a
                href={url.short_url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex-1 py-3 px-4 rounded-xl bg-primary hover:bg-primary-container text-on-primary font-semibold text-xs flex items-center justify-center space-x-2 transition shadow-md"
              >
                <span>{isLockedPreview ? 'Enter Passcode' : 'Proceed to Link'}</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
};
