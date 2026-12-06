// Copyright (c) 2026 G-ynthetic Labs LLC. All rights reserved.
// Proprietary and confidential. Trade secret of G-ynthetic Labs LLC. Unauthorized copying, use or disclosure is prohibited. See LICENSE.
/**
 * The decision for one voice check, the pause after too many that did not pass, and the recording check for
 * synthetic, cloned or converted speech (a spoofing countermeasure). Only here are scores compared with the owner's
 * numbers; the engines only score.
 *
 * Spec: docs/design.md § Voice sign-in › The decision (and why it is never a NIST SP 800-63B-4 authenticator), › The
 * recording check · POL-INTEGRITY-001 (no invented numbers; unset refuses)
 * Source of truth: the owner's settings (`threshold`, `maxDigitErrors`, `minSpeechMs`, `lockoutThreshold`,
 * `lockoutMinutes`, and `spoof`: false, or model, aggregation and threshold)
 * @feature accounts-voice
 * @address voice.verify.decide
 *
 * How it works. `decideVoice` passes a check only when every part holds and lists every part that does not: the
 * clip is at least `minSpeechMs` long (V312; a clip whose length cannot be read does not pass), the speaker score is
 * at least `threshold` (V310), and the digits heard are at most `maxDigitErrors` edits from the challenge (V311).
 * The evidence must be for the account's own voiceprint. `afterCheck` gives the record to keep: a pass clears the
 * count; a check that did not pass counts up, and reaching `lockoutThreshold` pauses voice checks for
 * `lockoutMinutes` (V302) and starts the count again, the same rule as passwords.
 *
 * The recording check. `readSpoofSettings` needs `voice.spoof` set (A100): `false` turns the check off on the owner's
 * word, and an object turns it on with the countermeasure `model` id, the `aggregation` (min, mean or single) and the
 * `threshold`, a bona fide log-odds the owner calibrated on the deployment's own recordings for that model and
 * aggregation (V101 when one is wrong). There is no default threshold, because the right one differs by microphone
 * and channel. `decideSpoof` passes a score at or above the threshold. A score from another model or aggregation
 * cannot be compared with the threshold, so it is refused as V112 and never read as a pass; a score below the
 * threshold is V313, which says the same words to the person as the other parts of a check that did not pass.
 */
import { type Issue, type RawSettings, type Result, fail, isText, iso, issue, ok, refuse, section } from '@accounts/core';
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

/** How window scores are combined into one score. */
export const SPOOF_AGGREGATIONS = Object.freeze(['min', 'mean', 'single'] as const);
export type SpoofAggregation = (typeof SPOOF_AGGREGATIONS)[number];

/** The owner's recording check: which model and aggregation, and the threshold calibrated for them. */
export interface SpoofSettings {
  readonly model: string;
  readonly aggregation: SpoofAggregation;
  readonly threshold: number;
}

/** One score, in the shape adapter-lib's spoof engines give it. */
export interface SpoofScore {
  readonly modelId: string;
  readonly aggregation: string;
  readonly score: number;
}

/** The owner's recording check, `null` when the owner turned it off, or every reason it cannot be used. */
export function readSpoofSettings(settings: RawSettings): Result<SpoofSettings | null> {
  const raw = section(settings, 'voice')['spoof'];
  if (raw === undefined || raw === null) return fail([issue('A100', '/voice', 'not set: spoof (false, or model, aggregation and threshold)')]);
  if (raw === false) return ok(null);
  if (typeof raw !== 'object' || Array.isArray(raw)) return fail([issue('V101', '/voice/spoof', 'false, or an object')]);
  const s = raw as Readonly<Record<string, unknown>>;
  const issues: Issue[] = [];
  const missing = (name: string): boolean => s[name] === undefined || s[name] === null;
  for (const name of ['model', 'aggregation', 'threshold']) if (missing(name)) issues.push(issue('A100', '/voice/spoof', `not set: ${name}`));
  if (!missing('model') && (!isText(s['model']) || !s['model'].trim())) issues.push(issue('V101', '/voice/spoof/model', 'a model id'));
  if (!missing('aggregation') && !SPOOF_AGGREGATIONS.includes(s['aggregation'] as SpoofAggregation)) {
    issues.push(issue('V101', '/voice/spoof/aggregation', SPOOF_AGGREGATIONS.join(', ')));
  }
  const t = s['threshold'];
  if (!missing('threshold') && (typeof t !== 'number' || !Number.isFinite(t))) issues.push(issue('V101', '/voice/spoof/threshold', 'a finite number'));
  if (issues.length > 0) return fail(issues);
  return ok(Object.freeze({ model: (s['model'] as string).trim(), aggregation: s['aggregation'] as SpoofAggregation, threshold: t as number }));
}

/** Whether one recording passes the check: V112 for a score that cannot be compared, V313 for one below the threshold. */
export function decideSpoof(score: SpoofScore, s: SpoofSettings): Result<true> {
  if (score.modelId !== s.model || score.aggregation !== s.aggregation || !Number.isFinite(score.score)) {
    return fail([issue('V112', '/audio', 'the score is not for the calibrated model and aggregation')]);
  }
  return score.score >= s.threshold ? ok(true) : fail([issue('V313', '/audio')]);
}
