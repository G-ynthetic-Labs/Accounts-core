// Copyright (c) 2026 G-ynthetic Labs LLC. All rights reserved.
// Proprietary and confidential. Trade secret of G-ynthetic Labs LLC. Unauthorized copying, use or disclosure is prohibited. See LICENSE.
/**
 * Enrolling a voice for an account: the person records a few clips, the speaker engine on this computer makes a
 * voiceprint from them, and the account keeps a record of it with the consent behind it and the date it must be
 * deleted by. Nothing is enrolled without a reference to the signed consent.
 *
 * Spec: docs/design.md § Voice sign-in › Enrollment, Training · Illinois BIPA 740 ILCS 14/15 (written release, retention
 * schedule) as engineering guidance, not legal advice
 * Source of truth: the product's sealed store (`voice-…`); the speaker engine's own store for the voiceprint
 * @feature accounts-voice
 * @address voice.enroll.enrollment
 *
 * How it works. `enrollVoice` refuses an empty consent reference (V204) and an account that already has a voice
 * (V201). It makes a voiceprint id that says nothing about the account and sets the consent to end `retentionDays`
 * after now. Inside one audited change it asks the engine to enroll (the owner's threshold goes with it, so the
 * engine can check the clips are one voice), then writes the record. If the record cannot be written, the new
 * voiceprint is deleted again so no voiceprint is ever kept without its record. An engine failure becomes a voice
 * code (`codeForFault`). `voiceView` is what a screen may show: never the voiceprint id or a score.
 *
 * Training: the person adds recordings whenever they like, so the voiceprint learns how they sound on other days,
 * microphones and rooms. `trainVoice` reads the record (V200), refuses while the voice is paused after checks that did
 * not pass (V302, so a pause cannot be trained away) or when consent has ended (V203), and refuses empty recordings
 * (V202). Inside one audited change it asks the engine to add them with the owner's threshold; the engine refuses a
 * recording that does not match the enrolled voice, so someone else is never added (V202). The record is unchanged:
 * the voiceprint lives in the engine and the record only points at it.
 */
import { type Documents, type Result, iso, ok, refuse } from '@accounts/core';
import { codeForFault } from '../setup/codes.ts';
import type { VoiceSettings } from '../setup/settings.ts';
import { VOICE_FORMAT, type VoiceEngines, type VoiceRecord, consentActive, newSpeakerId, recordName } from './record.ts';
import { readRecord } from './removal.ts';

const DAY_MS = 86_400_000;

/** What the voice factor works with: the store and audit log, the owner's settings, the product's engines. */
export interface VoiceDeps {
  readonly docs: Documents;
  readonly settings: VoiceSettings;
  readonly engines: VoiceEngines;
}

/** What a screen may show about an account's voice. */
export interface VoiceView {
  readonly enrolledAt: string;
  readonly consentEndsAt: string;
  readonly pausedUntil: string | null;
}

/** The screen's view of a record. */
export const voiceView = (r: VoiceRecord, nowMs: number): VoiceView => Object.freeze({
  enrolledAt: r.enrolledAt,
  consentEndsAt: r.consent.expiresAt,
  pausedUntil: r.lockedUntil !== null && Date.parse(r.lockedUntil) > nowMs ? r.lockedUntil : null,
});

/** Enrolls the person's voice for `account` from `samples` (WAV clips), under the signed consent at `evidenceRef`. */
export async function enrollVoice(deps: VoiceDeps, account: string, samples: readonly Uint8Array[], evidenceRef: unknown): Promise<Result<VoiceView>> {
  const { docs, settings, engines } = deps;
  if (typeof evidenceRef !== 'string' || evidenceRef.trim() === '') return docs.refused('voice-enroll', account, refuse('V204', '/evidenceRef'));
  if (docs.has(recordName(account))) return docs.refused('voice-enroll', account, refuse('V201', '/voice'));
  if (samples.length === 0 || samples.some((s) => !(s instanceof Uint8Array) || s.length === 0)) {
    return docs.refused('voice-enroll', account, refuse('V202', '/samples'));
  }
  const now = docs.clock.now();
  const speakerId = newSpeakerId();
  const consent = { purpose: settings.consentPurpose, evidenceRef: evidenceRef.trim(), grantedAt: iso(now), expiresAt: iso(now + settings.retentionDays * DAY_MS) };
  return docs.changeAsync('voice-enroll', account, async () => {
    let modelId: string;
    try {
      const out = await engines.speaker.engine.enroll({
        ...engines.speaker.ctx, speakerId, samples, threshold: settings.threshold,
        consent: { purpose: consent.purpose, evidenceRef: consent.evidenceRef, expiresAt: consent.expiresAt },
      });
      modelId = out.modelId;
    } catch (err) {
      return refuse(codeForFault(err), '/samples');
    }
    const record: VoiceRecord = Object.freeze({ format: VOICE_FORMAT, account, speakerId, modelId, enrolledAt: iso(now), consent, failures: 0, lockedUntil: null });
    const w = docs.write(recordName(account), record);
    if (!w.ok) {
      await engines.speaker.engine.forget({ ...engines.speaker.ctx, speakerId }).catch(() => undefined);
      return w;
    }
    return ok(voiceView(record, now));
  });
}

/** How many recordings the voiceprint holds after training, and what a screen may show. */
export interface VoiceTrained extends VoiceView {
  readonly recordings: number;
}

/** Adds `samples` (WAV clips) to the enrolled voice of `account`. */
export async function trainVoice(deps: VoiceDeps, account: string, samples: readonly Uint8Array[]): Promise<Result<VoiceTrained>> {
  const { docs, settings, engines } = deps;
  const rec = readRecord(docs, account);
  if (!rec.ok) return docs.refused('voice-train', account, rec);
  const now = docs.clock.now();
  if (voiceView(rec.value, now).pausedUntil !== null) return docs.refused('voice-train', account, refuse('V302', '/voice'));
  if (!consentActive(rec.value, now)) return docs.refused('voice-train', account, refuse('V203', '/voice'));
  if (samples.length === 0 || samples.some((s) => !(s instanceof Uint8Array) || s.length === 0)) {
    return docs.refused('voice-train', account, refuse('V202', '/samples'));
  }
  return docs.changeAsync('voice-train', account, async () => {
    try {
      const out = await engines.speaker.engine.addSamples({
        ...engines.speaker.ctx, speakerId: rec.value.speakerId, samples, threshold: settings.threshold,
      });
      return ok(Object.freeze({ ...voiceView(rec.value, now), recordings: out.samples }));
    } catch (err) {
      const code = codeForFault(err);
      return refuse(code === 'V200' ? 'V111' : code, '/samples');
    }
  });
}
