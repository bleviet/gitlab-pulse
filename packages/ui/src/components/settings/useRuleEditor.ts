import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchRuleText } from "../../lib/api";
import { buildLabelInventory } from "../../lib/labelInventory";
import { buildProjectInventory } from "../../lib/projectInventory";
import { issuesGovernedBy } from "../../lib/setupNudge";
import { validateRuleSet } from "../../lib/ruleDraft";
import { downloadTextFile } from "../../lib/ruleFile";
import { describeLoadErrors } from "../../lib/ruleLoadErrors";
import { mergeProblems } from "../../lib/ruleImpact";
import type { SuggestSection } from "../../lib/ruleSuggestions";
import type {
  IssueItem,
  LabelStyle,
  PaletteDefaults,
  RuleSaveResponse,
  RuleSetBody,
  SectionId,
} from "../../lib/types";
import { refreshAfterSave, runSave, warnIfIneffective, type Notice } from "./saveFlow";
import { useRulePreview } from "./useRulePreview";
import { useRuleSetActions } from "./useRuleSetActions";
import { useRuleSetsData } from "./useRuleSetsData";
import { useProblemSummary, useRuleContext } from "./useWorkspaceProblems";

export type RulePopoverId =
  | "mix"
  | "stages"
  | "quality"
  | "contexts"
  | "impact"
  | "projects"
  | "colors"
  | "history"
  | "text";

export type MixSubTab = "priority" | "type";

export interface ActiveRulePopover {
  id: RulePopoverId;
  anchor: HTMLElement | null;
  placement: "right" | "bottom";
  subTab?: MixSubTab;
  /** Open the label suggestions of the section straight away. */
  suggest?: boolean;
}

const NO_PROJECTS: number[] = [];
const NO_PALETTE: PaletteDefaults = { light: {}, dark: {} };

export function popoverForSection(section: SectionId): {
  id: RulePopoverId;
  subTab?: MixSubTab;
} {
  if (section === "priority" || section === "type") {
    return { id: "mix", subTab: section };
  }
  return { id: section };
}

interface UseRuleEditorInput {
  enabled: boolean;
  isAdmin: boolean;
  activeTeamFilter: string;
  issues: IssueItem[];
  labelStyles: Record<string, LabelStyle>;
  onReloadDashboard: () => Promise<void>;
}

export function useRuleEditor({
  enabled,
  isAdmin,
  activeTeamFilter,
  issues,
  labelStyles,
  onReloadDashboard,
}: UseRuleEditorInput) {
  const {
    loadState,
    loadError,
    response,
    setResponse,
    selectedName,
    setSelectedName,
    draft,
    setDraft,
    serverProblems,
    setServerProblems,
    selected,
    dirty,
    load,
    reset: resetRuleSets,
  } = useRuleSetsData();

  const [editMode, setEditMode] = useState(false);
  const [unlockPopoverOpen, setUnlockPopoverOpen] = useState(false);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [activePopover, setActivePopover] = useState<ActiveRulePopover | null>(null);
  const [newRuleSetOpen, setNewRuleSetOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [brokenFile, setBrokenFile] = useState<string | null>(null);
  const pendingSetup = useRef<SuggestSection | null>(null);

  const canEdit = enabled && editMode && isAdmin && !sessionExpired;

  const inventory = useMemo(() => buildLabelInventory(issues, labelStyles), [issues, labelStyles]);
  const projectInventory = useMemo(() => buildProjectInventory(issues), [issues]);

  const { claimedBy, ruleContext } = useRuleContext(
    response,
    selectedName,
    selected?.rule.project_ids ?? NO_PROJECTS,
  );
  const defaultName = response?.default_name ?? null;
  const isDefault = selected !== null && selected.name === defaultName;
  const ruleSets = response?.rule_sets ?? [];
  const loadErrors = useMemo(
    () => describeLoadErrors(response?.load_errors ?? {}, response?.rule_sets ?? []),
    [response],
  );
  const teamNames = ruleSets.map((r) => r.rule.team);
  const otherTeamNames = ruleSets
    .filter((r) => r.name !== selectedName)
    .map((r) => r.rule.team);

  const draftProjectIds = draft?.project_ids;
  const suggestInventory = useMemo(() => {
    if (!response || selectedName === null || !draftProjectIds) return inventory;
    const governed = issuesGovernedBy(
      issues,
      response.rule_sets,
      response.default_name,
      selectedName,
      draftProjectIds,
    );
    return buildLabelInventory(governed, labelStyles);
  }, [response, selectedName, draftProjectIds, issues, labelStyles, inventory]);

  const clientProblems = useMemo(
    () => (draft ? validateRuleSet(draft, ruleContext) : []),
    [draft, ruleContext],
  );

  const preview = useRulePreview({
    enabled: canEdit && loadState === "ready" && !!selected && clientProblems.length === 0,
    name: selectedName,
    draft,
  });

  useEffect(() => {
    if (!preview.unauthorized) return;
    setSessionExpired(true);
    setUnlockPopoverOpen(true);
  }, [preview.unauthorized]);

  useEffect(() => {
    if (!isAdmin && editMode) {
      setEditMode(false);
      setActivePopover(null);
      setBrokenFile(null);
      setNewRuleSetOpen(false);
      setImportOpen(false);
    }
  }, [isAdmin, editMode]);

  const allProblems = useMemo(
    () => mergeProblems(clientProblems, serverProblems, preview.problems),
    [clientProblems, serverProblems, preview.problems],
  );
  const { problems, unplacedProblems, problemCountBySection } = useProblemSummary(
    allProblems,
    draft,
  );

  const handleSessionExpired = useCallback(() => {
    setSessionExpired(true);
    setUnlockPopoverOpen(true);
  }, []);

  const actions = useRuleSetActions({
    selected,
    load,
    onReloadDashboard,
    setNotice,
    onSessionExpired: handleSessionExpired,
  });

  const enterEditMode = useCallback(() => {
    setEditMode(true);
    setSessionExpired(false);
    setNotice(null);
    const preferred =
      activeTeamFilter !== "All"
        ? (ruleSets.find((r) => r.rule.team === activeTeamFilter)?.name ?? selectedName)
        : selectedName;
    void load(preferred);
  }, [activeTeamFilter, load, ruleSets, selectedName]);

  const exitEditMode = useCallback(() => {
    if (saving) return;
    if (dirty && !window.confirm("Discard unsaved changes?")) return;
    setEditMode(false);
    setActivePopover(null);
    setBrokenFile(null);
    setNewRuleSetOpen(false);
    setImportOpen(false);
    setNotice(null);
    if (selected) {
      setDraft(selected.rule);
      setServerProblems([]);
    }
  }, [saving, dirty, selected, setDraft, setServerProblems]);

  const toggleEditMode = useCallback(() => {
    if (!enabled) return;
    if (editMode) {
      exitEditMode();
      return;
    }
    if (!isAdmin || sessionExpired) {
      setUnlockPopoverOpen((prev) => !prev);
      return;
    }
    enterEditMode();
  }, [enabled, editMode, exitEditMode, isAdmin, sessionExpired, enterEditMode]);

  const openSuggestions = useCallback((section: SuggestSection) => {
    const target = popoverForSection(section);
    setActivePopover({ ...target, anchor: null, placement: "bottom", suggest: true });
  }, []);

  const handleUnlocked = useCallback(() => {
    setUnlockPopoverOpen(false);
    setSessionExpired(false);
    if (!editMode) {
      enterEditMode();
      if (pendingSetup.current) openSuggestions(pendingSetup.current);
    }
    pendingSetup.current = null;
  }, [editMode, enterEditMode, openSuggestions]);

  useEffect(() => {
    if (!unlockPopoverOpen) pendingSetup.current = null;
  }, [unlockPopoverOpen]);

  /** Unlocks editing (asking for the password when needed) and shows the label suggestions of `section`. */
  const startSetup = useCallback(
    (section: SuggestSection) => {
      if (!enabled || editMode) return;
      if (!isAdmin || sessionExpired) {
        pendingSetup.current = section;
        setUnlockPopoverOpen(true);
        return;
      }
      enterEditMode();
      openSuggestions(section);
    },
    [enabled, editMode, isAdmin, sessionExpired, enterEditMode, openSuggestions],
  );

  const openPopover = useCallback(
    (
      id: RulePopoverId,
      anchor: HTMLElement | null,
      placement: "right" | "bottom" = "bottom",
      subTab?: MixSubTab,
    ) => {
      setActivePopover((prev) => {
        if (prev && prev.id === id && prev.anchor === anchor && (!subTab || prev.subTab === subTab)) {
          return null;
        }
        return { id, anchor, placement, subTab: subTab ?? (id === "mix" ? "priority" : undefined) };
      });
    },
    [],
  );

  const closePopover = useCallback(() => {
    setActivePopover(null);
  }, []);

  const setMixSubTab = useCallback((subTab: MixSubTab) => {
    setActivePopover((prev) =>
      prev && prev.id === "mix" ? { ...prev, subTab, suggest: false } : prev,
    );
  }, []);

  const focusSection = useCallback((section: SectionId) => {
    const target = popoverForSection(section);
    setActivePopover({
      id: target.id,
      anchor: null,
      placement: "bottom",
      subTab: target.subTab,
    });
  }, []);

  const updateDraft = useCallback(
    (next: RuleSetBody) => {
      setDraft(next);
      setServerProblems([]);
    },
    [setDraft, setServerProblems],
  );

  const handleSelectRuleSet = useCallback(
    (name: string) => {
      if (dirty && !window.confirm("Discard unsaved changes?")) return;
      const next = response?.rule_sets.find((r) => r.name === name);
      if (!next) return;
      setSelectedName(name);
      setDraft(next.rule);
      setServerProblems([]);
      setNotice(null);
    },
    [dirty, response, setSelectedName, setDraft, setServerProblems],
  );

  const handleDiscard = useCallback(() => {
    if (!selected) return;
    setDraft(selected.rule);
    setServerProblems([]);
    setNotice(null);
  }, [selected, setDraft, setServerProblems]);

  const handleSave = useCallback(async () => {
    if (!selected || !draft) return;
    await runSave({
      selected,
      draft,
      setSaving,
      setNotice,
      setServerProblems,
      setResponse,
      setDraft,
      setSessionExpired,
      setUnlockOpen: setUnlockPopoverOpen,
      setSection: focusSection,
      onReloadDashboard,
    });
  }, [selected, draft, setServerProblems, setResponse, setDraft, focusSection, onReloadDashboard]);

  const handleLoadVersion = useCallback(
    (rule: RuleSetBody, text: string) => {
      if (!draft) return;
      updateDraft({ ...rule, team: draft.team, project_ids: draft.project_ids });
      setNotice({ kind: "info", text });
    },
    [draft, updateDraft],
  );

  const handleCreateRuleSet = useCallback(
    async (team: string, projectIds: number[]) => {
      if (await actions.create(team, projectIds)) {
        setNewRuleSetOpen(false);
      }
    },
    [actions],
  );

  const handleYamlSaved = useCallback(
    async (res: RuleSaveResponse) => {
      setResponse((prev) =>
        prev
          ? {
              ...prev,
              rule_sets: prev.rule_sets.map((r) =>
                r.name === res.rule_set.name ? res.rule_set : r,
              ),
            }
          : prev,
      );
      setDraft(res.rule_set.rule);
      setServerProblems([]);
      setSessionExpired(false);
      const ineffective = await refreshAfterSave(res.rule_set.name, setResponse);
      if (res.job.success) {
        try {
          await onReloadDashboard();
          setNotice(
            warnIfIneffective(
              { kind: "success", text: "YAML saved. The dashboard has been recalculated." },
              ineffective,
            ),
          );
        } catch {
          setNotice({
            kind: "warning",
            text: "YAML saved and recalculated, but the dashboard could not be refreshed. Use the refresh button in the top bar.",
          });
        }
      } else {
        setNotice({
          kind: "warning",
          text: "YAML was saved, but recalculating the dashboard failed.",
          job: res.job,
        });
      }
    },
    [setResponse, setDraft, setServerProblems, onReloadDashboard],
  );

  /** Opens a rule file that cannot be read in the YAML editor, so it can be fixed. */
  const openBrokenFile = useCallback((name: string) => {
    setActivePopover(null);
    setBrokenFile(name);
  }, []);

  const closeBrokenFile = useCallback(() => setBrokenFile(null), []);

  const handleBrokenFileSaved = useCallback(
    async (res: RuleSaveResponse) => {
      setBrokenFile(null);
      setSessionExpired(false);
      const ineffective = await refreshAfterSave(res.rule_set.name, setResponse);
      if (selectedName === null) await load(res.rule_set.name);
      if (!res.job.success) {
        setNotice({
          kind: "warning",
          text: "YAML was saved, but recalculating the dashboard failed.",
          job: res.job,
        });
        return;
      }
      try {
        await onReloadDashboard();
        setNotice(
          warnIfIneffective(
            { kind: "success", text: "YAML saved. The dashboard has been recalculated." },
            ineffective,
          ),
        );
      } catch {
        setNotice({
          kind: "warning",
          text: "YAML saved and recalculated, but the dashboard could not be refreshed. Use the refresh button in the top bar.",
        });
      }
    },
    [selectedName, load, setResponse, onReloadDashboard],
  );

  const handleExportYaml = useCallback(async () => {
    if (!selected) return;
    try {
      const { text } = await fetchRuleText(selected.name);
      await downloadTextFile(`${selected.name}.yaml`, text);
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Exporting the YAML failed",
      });
    }
  }, [selected]);

  const openImport = useCallback(() => {
    actions.resetImport();
    setActivePopover(null);
    setImportOpen(true);
  }, [actions]);

  const handleImportYaml = useCallback(
    async (name: string, text: string) => {
      if (await actions.importText(name, text)) {
        setImportOpen(false);
      }
    },
    [actions],
  );

  /** Drop everything tied to the previous instance, e.g. after switching profile. */
  const reset = useCallback(() => {
    setEditMode(false);
    setUnlockPopoverOpen(false);
    setSessionExpired(false);
    setActivePopover(null);
    setBrokenFile(null);
    setNewRuleSetOpen(false);
    setImportOpen(false);
    setNotice(null);
    actions.resetCreate();
    actions.resetImport();
    resetRuleSets();
  }, [actions, resetRuleSets]);

  const openNewRuleSet = useCallback(() => {
    actions.resetCreate();
    setActivePopover(null);
    setNewRuleSetOpen(true);
  }, [actions]);

  return {
    editMode,
    canEdit,
    unlockPopoverOpen,
    setUnlockPopoverOpen,
    activePopover,
    openPopover,
    closePopover,
    setMixSubTab,
    newRuleSetOpen,
    setNewRuleSetOpen,
    openNewRuleSet,
    importOpen,
    setImportOpen,
    openImport,
    reset,
    handleExportYaml,
    handleImportYaml,
    loadState,
    loadError,
    load,
    response,
    ruleSets,
    loadErrors,
    brokenFile,
    openBrokenFile,
    closeBrokenFile,
    handleBrokenFileSaved,
    selected,
    selectedName,
    defaultName,
    isDefault,
    paletteDefaults: response?.palette_defaults ?? NO_PALETTE,
    draft,
    dirty,
    saving,
    notice,
    setNotice,
    inventory,
    suggestInventory,
    projectInventory,
    claimedBy,
    teamNames,
    otherTeamNames,
    problems,
    allProblems,
    unplacedProblems,
    problemCountBySection,
    preview,
    actions,
    toggleEditMode,
    startSetup,
    exitEditMode,
    handleUnlocked,
    handleSessionExpired,
    updateDraft,
    handleSelectRuleSet,
    handleDiscard,
    handleSave,
    handleYamlSaved,
    handleLoadVersion,
    handleCreateRuleSet,
  };
}
