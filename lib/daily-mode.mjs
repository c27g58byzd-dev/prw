// Pure constants/predicates for the standalone daily-mode preset (parallel to PRW's prw-lead).
// No side effects; shared by the Host half and tests. client.js is a browser module and mirrors the id.
export const DAILY_MODE_PRESET_ID = "daily-mode";
export const PRW_LEAD_PRESET_ID = "prw-lead";
/** PRW workflow skills that must never be visible to (or loadable by) a daily-mode session. */
export const DAILY_EXCLUDED_PRW_SKILLS = Object.freeze(["multiagent-pipeline", "prw-decision", "review"]);

export function isDailyModePreset(id) {
  return id === DAILY_MODE_PRESET_ID;
}

export function isPrwLeadPreset(id) {
  return id === PRW_LEAD_PRESET_ID;
}
