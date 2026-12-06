// Copyright (c) 2026 G-ynthetic Labs LLC. All rights reserved.
// Proprietary and confidential. Trade secret of G-ynthetic Labs LLC. Unauthorized copying, use or disclosure is prohibited. See LICENSE.
/**
 * The decision for one voice check, and the pause after too many that did not pass. Only here are scores compared
 * with the owner's numbers; the engines only score.
 *
 * Spec: docs/design.md § Voice sign-in › The decision (and why it is never a NIST SP 800-63B-4 authenticator)
 * Source of truth: the owner's settings (`threshold`, `maxDigitErrors`, `minSpeechMs`, `lockoutThreshold`,
 * `lockoutMinutes`)
 * @feature accounts-voice
 * @address voice.verify.decide
 *
 * How it works. `decideVoice` passes a check only when every part holds and lists every part that does not: the
 * clip is at least `minSpeechMs` long (V312; a clip whose length cannot be read does not pass), the speaker score is
 * at least `threshold` (V310), and the digits heard are at most `maxDigitErrors` edits from the challenge (V311).
 * The evidence must be for the account's own voiceprint. `afterCheck` gives the record to keep: a pass clears the
 * count; a check that did not pass counts up, and reaching `lockoutThreshold` pauses voice checks for
 * `lockoutMinutes` (V302) and starts the count again, the same rule as passwords.
 */
import { type Result, fail, iso, issue, ok, refuse } from '@accounts/core';
import type { VoiceEvidence } from 'adapter-lib/liveness';
import type { VoiceRecord } from '../enroll/record.ts';
import type { VoiceSettings } from '../setup/settings.ts';

/** Whether one check passes; every part that does not is listed. */
export function decideVoice(evidence: VoiceEvidence, rec: VoiceRecord, s: VoiceSettings): Result<true> {
  if (evidence.speakerId !== rec.speakerId) return refuse('A200', '/evidence', 'the score is for another voiceprint');
  const issues = [];
  if (evidence.durationMs === null || evidence.durationMs < s.minSpeechMs) issues.push(issue('V312', '/audio'));
  if (!(evidence.score >= s.threshold)) issues.push(issue('V310', '/audio'));
  if (!(evidence.challenge.distance <= s.maxDigitErrors)) issues.push(issue('V311', '/audio'));
  return issues.length > 0 ? fail(issues) : ok(true);
}

/** True while voice checks are paused for the account. */
export const isPaused = (rec: VoiceRecord, nowMs: number): boolean => rec.lockedUntil !== null && Date.parse(rec.lockedUntil) > nowMs;

/** The record to keep after a check, and the result to give: a pause replaces the reasons with V302. */
export function afterCheck(rec: VoiceRecord, decided: Result<true>, s: VoiceSettings, nowMs: number): { readonly next: VoiceRecord; readonly result: Result<true> } {
  if (decided.ok) return { next: Object.freeze({ ...rec, failures: 0, lockedUntil: null }), result: decided };
  const failures = rec.failures + 1;
  if (failures >= s.lockoutThreshold) {
    return {
      next: Object.freeze({ ...rec, failures: 0, lockedUntil: iso(nowMs + s.lockoutMinutes * 60_000) }),
      result: fail([...decided.issues, issue('V302', '/voice')]),
    };
  }
  return { next: Object.freeze({ ...rec, failures, lockedUntil: null }), result: decided };
}
