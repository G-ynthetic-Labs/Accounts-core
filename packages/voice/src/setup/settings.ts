// Copyright (c) 2026 G-ynthetic Labs LLC. All rights reserved.
// Proprietary and confidential. Trade secret of G-ynthetic Labs LLC. Unauthorized copying, use or disclosure is prohibited. See LICENSE.
/**
 * The owner's settings for voice sign-in, read all at once so the owner sees every missing one together. Voice
 * sign-in is off until the owner turns it on, and every number is the owner's: the similarity threshold comes from
 * calibrating the speaker model on the deployment's own microphones (Voice-Analyzer tools/evaluate.py).
 *
 * Spec: docs/design.md § Voice sign-in › Settings · POL-INTEGRITY-001 (no invented numbers; unset refuses)
 * Source of truth: the deployment's settings (`voice`: enabled, threshold, challengeDigits, challengeSeconds,
 * maxDigitErrors, minSpeechMs, lockoutThreshold, lockoutMinutes, retentionDays, consentPurpose, allowOnlineEngines)
 * @feature accounts-voice
 * @address voice.setup.settings
 *
 * How it works. `readVoiceSettings` refuses with V100 unless `enabled` is exactly `true`. It needs the whole numbers
 * above zero (A100 missing, A101 wrong, from the core), `maxDigitErrors` as a whole number from zero up (0 means every
 * digit must be heard right), `threshold` as a number between -1 and 1 (V101), a `consentPurpose` the person is shown
 * and the release names (V101 when empty), and `allowOnlineEngines` as exactly true or false (A100 unset, V101
 * otherwise). Every problem is listed in one failure.
 */
import { type Issue, type RawSettings, type Result, fail, isText, issue, ok, section, wholeNumbers } from '@accounts/core';

const WHOLE = ['challengeDigits', 'challengeSeconds', 'minSpeechMs', 'lockoutThreshold', 'lockoutMinutes', 'retentionDays'] as const;

export interface VoiceSettings extends Readonly<Record<(typeof WHOLE)[number], number>> {
  readonly threshold: number;
  readonly maxDigitErrors: number;
  readonly consentPurpose: string;
  readonly allowOnlineEngines: boolean;
}

/** The owner's voice settings, or every reason they cannot be used. */
export function readVoiceSettings(settings: RawSettings): Result<VoiceSettings> {
  const s = section(settings, 'voice');
  if (s['enabled'] !== true) return fail([issue('V100', '/voice/enabled')]);
  const issues: Issue[] = [];
  const n = wholeNumbers(s, WHOLE, '/voice');
  if (!n.ok) issues.push(...n.issues);
  const missing = (name: string): boolean => s[name] === undefined || s[name] === null;
  const t = s['threshold'];
  if (missing('threshold')) issues.push(issue('A100', '/voice', 'not set: threshold'));
  else if (typeof t !== 'number' || !Number.isFinite(t) || t <= -1 || t >= 1) issues.push(issue('V101', '/voice/threshold', 'a number between -1 and 1'));
  const e = s['maxDigitErrors'];
  if (missing('maxDigitErrors')) issues.push(issue('A100', '/voice', 'not set: maxDigitErrors'));
  else if (typeof e !== 'number' || !Number.isSafeInteger(e) || e < 0) issues.push(issue('V101', '/voice/maxDigitErrors', 'a whole number from 0'));
  if (missing('consentPurpose')) issues.push(issue('A100', '/voice', 'not set: consentPurpose'));
  else if (!isText(s['consentPurpose']) || !s['consentPurpose'].trim()) issues.push(issue('V101', '/voice/consentPurpose'));
  if (missing('allowOnlineEngines')) issues.push(issue('A100', '/voice', 'not set: allowOnlineEngines'));
  else if (typeof s['allowOnlineEngines'] !== 'boolean') issues.push(issue('V101', '/voice/allowOnlineEngines', 'true or false'));
  if (!n.ok || issues.length > 0) return fail(issues);
  if (typeof e === 'number' && e >= n.value.challengeDigits) {
    return fail([issue('V101', '/voice/maxDigitErrors', 'fewer than challengeDigits')]);
  }
  return ok(Object.freeze({
    ...n.value,
    threshold: t as number,
    maxDigitErrors: e as number,
    consentPurpose: (s['consentPurpose'] as string).trim(),
    allowOnlineEngines: s['allowOnlineEngines'] as boolean,
  }));
}
