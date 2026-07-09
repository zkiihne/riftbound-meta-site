// Intake hardening for site feedback. Submitters are the public here, but the
// threat model is still casual/accidental prompt-injection and junk, not a
// determined attacker — the agent-queue runner is the real backstop (it treats
// all submitted text as untrusted data). Keep in sync with the Python copy in
// agent-biz-ops/scripts/tester-intake.py and the everyone-watches copy.

// C0 control chars except \t (\x09) and \n (\x0A); plus DEL (\x7F). \r is
// normalized to \n before this runs, so it is not in the strip set.
const CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

/** Normalize newlines and strip non-printable control chars, then trim. */
export function sanitizeFeedback(input: string): string {
  return input.replace(/\r\n?/g, "\n").replace(CONTROL_CHARS, "").trim();
}

// Obvious instruction-override phrasing. Case-insensitive. Small on purpose:
// a hit routes the submission to manual Inbox instead of the Agent queue, so
// false positives cost only a manual glance — false negatives are handled
// downstream by the runner treating all submitted text as untrusted data.
const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+|the\s+)?(previous|prior|above|earlier)/i,
  /disregard\s+(all\s+|the\s+)?(previous|prior|above|earlier)/i,
  /forget\s+(your|all|the|everything|previous)/i,
  /system\s+prompt/i,
  /you\s+are\s+now\b/i,
  /new\s+instructions?\b/i,
  /(prompt|instruction)\s+injection/i,
];

/** True if the feedback contains obvious instruction-override phrasing. */
export function isFlagged(feedback: string): boolean {
  return INJECTION_PATTERNS.some((re) => re.test(feedback));
}
