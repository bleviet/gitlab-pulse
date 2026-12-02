import { Wand2, X } from "lucide-react";

interface SetupBannerProps {
  count: number;
  onSetup: () => void;
  onDismiss: () => void;
}

export function SetupBanner({ count, onSetup, onDismiss }: SetupBannerProps) {
  return (
    <div className="setup-banner" role="status">
      <Wand2 size={14} aria-hidden="true" />
      <span className="setup-banner-text">
        {count} of your labels {count === 1 ? "isn't" : "aren't"} used by any rule yet.
      </span>
      <button type="button" className="insights-btn-primary edit-bar-btn" onClick={onSetup}>
        Set up your view
      </button>
      <button
        type="button"
        className="insights-icon-btn rule-popover-close"
        aria-label="Dismiss"
        onClick={onDismiss}
      >
        <X size={13} />
      </button>
    </div>
  );
}
