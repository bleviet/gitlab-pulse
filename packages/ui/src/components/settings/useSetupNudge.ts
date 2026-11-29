import { useEffect, useMemo, useState } from "react";
import { fetchRules } from "../../lib/api";
import {
  computeSetupNudge,
  dismissSetup,
  isSetupDismissed,
  setupDismissKey,
  type SetupNudge,
} from "../../lib/setupNudge";
import type { DashboardPayload, RuleSetsResponse } from "../../lib/types";

interface UseSetupNudgeInput {
  enabled: boolean;
  payload: DashboardPayload | null;
}

/** The setup banner's content, or null when it should not show; refetches the rules with each payload. */
export function useSetupNudge({ enabled, payload }: UseSetupNudgeInput) {
  const [rules, setRules] = useState<RuleSetsResponse | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || !payload) {
      setRules(null);
      return;
    }
    let cancelled = false;
    fetchRules()
      .then((res) => {
        if (!cancelled) setRules(res);
      })
      .catch(() => {
        if (!cancelled) setRules(null);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, payload]);

  const key = rules ? setupDismissKey(rules.rule_sets) : null;

  const nudge: SetupNudge | null = useMemo(() => {
    if (!payload || !rules || key === null || key === dismissedKey || isSetupDismissed(key)) {
      return null;
    }
    return computeSetupNudge(payload.issues, rules.rule_sets, rules.default_name);
  }, [payload, rules, key, dismissedKey]);

  const dismiss = () => {
    if (key === null) return;
    dismissSetup(key);
    setDismissedKey(key);
  };

  return { nudge, dismiss };
}
