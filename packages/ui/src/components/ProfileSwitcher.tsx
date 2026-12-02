import { useCallback, useEffect, useRef, useState } from "react";
import { Pencil, Plus, Trash2, X } from "lucide-react";
import { profileBadge, type Profile, type InsightsHost } from "../lib/host";
import { OnboardingModal } from "./OnboardingModal";

interface ProfileSwitcherProps {
  host: InsightsHost;
  /** Called after the active profile changed so the dashboard can reload. */
  onSwitched: () => void;
}

type Dialog = { mode: "add" } | { mode: "edit"; profile: Profile } | null;

export function ProfileSwitcher({ host, onSwitched }: ProfileSwitcherProps) {
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [error, setError] = useState<string | null>(null);
  const anchorRef = useRef<HTMLDivElement | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [list, active] = await Promise.all([host.listProfiles(), host.activeProfileId()]);
      setProfiles(list);
      setActiveId(active);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load profiles");
      setProfiles((prev) => prev ?? []);
    }
  }, [host]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (profiles === null) return null;

  const active = profiles.find((p) => p.id === activeId) ?? null;

  const handleSwitch = async (id: string) => {
    setOpen(false);
    if (id === activeId) return;
    setError(null);
    try {
      await host.switchProfile(id);
      await refresh();
      onSwitched();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not switch profile");
    }
  };

  const handleDelete = async (profile: Profile) => {
    if (!window.confirm(`Delete the profile "${profile.name}"? Its stored data is removed.`)) return;
    setError(null);
    try {
      await host.deleteProfile(profile.id);
      await refresh();
      if (profile.id === activeId) onSwitched();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete profile");
    }
  };

  const handleSaved = async (activated: boolean) => {
    setDialog(null);
    await refresh();
    if (activated) onSwitched();
  };

  const onboarding = profiles.length === 0;

  return (
    <div ref={anchorRef} className="profile-anchor">
      <button
        type="button"
        className="insights-icon-btn profile-badge"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={active ? `Instance: ${profileBadge(active)}` : "Choose a profile"}
        title={active ? `${profileBadge(active)} (switch instance)` : "Switch instance"}
        onClick={() => setOpen((v) => !v)}
      >
        <span>{active ? profileBadge(active) : "No profile"}</span>
      </button>

      {open && (
        <div className="scope-popover profile-popover" role="dialog" aria-label="Profiles">
          <div className="scope-popover-head">
            <span className="insights-panel-title">Profiles</span>
            <button
              type="button"
              className="insights-icon-btn rule-popover-close"
              aria-label="Close"
              onClick={() => setOpen(false)}
            >
              <X size={12} />
            </button>
          </div>
          <ul className="profile-list">
            {profiles.map((profile) => (
              <li key={profile.id} className="profile-row">
                <button
                  type="button"
                  className={`profile-row-main${profile.id === activeId ? " active" : ""}`}
                  aria-current={profile.id === activeId ? "true" : undefined}
                  onClick={() => void handleSwitch(profile.id)}
                >
                  {profileBadge(profile)}
                </button>
                <button
                  type="button"
                  className="insights-icon-btn"
                  aria-label={`Edit ${profile.name}`}
                  onClick={() => {
                    setOpen(false);
                    setDialog({ mode: "edit", profile });
                  }}
                >
                  <Pencil size={12} />
                </button>
                <button
                  type="button"
                  className="insights-icon-btn"
                  aria-label={`Delete ${profile.name}`}
                  onClick={() => void handleDelete(profile)}
                >
                  <Trash2 size={12} />
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="insights-btn-secondary"
            onClick={() => {
              setOpen(false);
              setDialog({ mode: "add" });
            }}
          >
            <Plus size={12} aria-hidden="true" />
            <span>Add profile</span>
          </button>
          {error && (
            <p className="settings-error-text" role="alert">
              {error}
            </p>
          )}
        </div>
      )}

      {!open && error && (
        <span className="settings-error-text" role="alert">
          {error}
        </span>
      )}

      {onboarding && dialog === null && (
        <OnboardingModal
          host={host}
          required
          activate
          onSaved={() => void handleSaved(true)}
        />
      )}
      {dialog?.mode === "add" && (
        <OnboardingModal
          host={host}
          activate
          onSaved={() => void handleSaved(true)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.mode === "edit" && (
        <OnboardingModal
          host={host}
          initial={dialog.profile}
          activate={dialog.profile.id === activeId}
          onSaved={() => void handleSaved(dialog.profile.id === activeId)}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
