// Copyright (c) 2026 G-ynthetic Labs LLC. All rights reserved.
// Proprietary and confidential. Trade secret of G-ynthetic Labs LLC. Unauthorized copying, use or disclosure is prohibited. See LICENSE.
/**
 * The voice record kept for an account in the product's sealed store: which voiceprint belongs to the account, the
 * consent behind it and until when it may be kept, and the count of checks that did not pass. The voiceprint itself
 * stays in the speaker engine's own encrypted store, under an id that says nothing about the account.
 *
 * Spec: docs/design.md § Voice sign-in › What is kept · Voice-Analyzer docs/PRIVACY.md (biometric data)
 * Source of truth: the product's sealed store (one `voice-…` item per account)
 * @feature accounts-voice
 * @address voice.enroll.record
 *
 * How it works. `recordName` turns `acct-<hex>` into `voice-<hex>`. `parseVoiceRecord` checks every field of a kept
 * record (A200 through the store's reader when it fails). A voiceprint id is `vp-` and 32 random hex characters, so
 * the engine's store cannot be joined to an account without this record. `VoiceEngines` is what the product plugs
 * in: a speaker engine and a speech engine with the context each needs (where the program is, the store, the key by
 * reference). `checkEngines` refuses an engine that breaks its contract (V111) or that sends audio off this computer
 * when the owner has not allowed it (V110), before any audio is sent.
 */
import { randomBytes } from 'node:crypto';
import { type Result, ok, refuse } from '@accounts/core';
import { type SpeakerEngine, speakerContractProblems } from 'adapter-lib/speaker-contract';
import { type SpeechEngine, speechContractProblems } from 'adapter-lib/speech-contract';

export const VOICE_FORMAT = 'accounts-voice/1';

export interface VoiceRecord {
  readonly format: typeof VOICE_FORMAT;
  readonly account: string;
  readonly speakerId: string;
  readonly modelId: string;
  readonly enrolledAt: string;
  readonly consent: { readonly purpose: string; readonly evidenceRef: string; readonly grantedAt: string; readonly expiresAt: string };
  readonly failures: number;
  readonly lockedUntil: string | null;
}

/** The product's engines: each with the context its calls need (never a key in plain text; see docs/design.md). */
export interface VoiceEngines {
  readonly speaker: { readonly engine: SpeakerEngine; readonly ctx: Readonly<Record<string, unknown>> };
  readonly speech: { readonly engine: SpeechEngine; readonly ctx: Readonly<Record<string, unknown>> };
}

/** The store name of an account's voice record. */
export const recordName = (account: string): string => `voice-${account.replace(/^acct-/, '')}`;

/** A new voiceprint id that says nothing about the account. */
export const newSpeakerId = (): string => `vp-${randomBytes(16).toString('hex')}`;

const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const instant = (v: unknown): v is string => text(v) && !Number.isNaN(Date.parse(v));

/** Checks a kept voice record. */
export function parseVoiceRecord(raw: unknown): Result<VoiceRecord> {
  const r = (raw ?? {}) as Readonly<Record<string, unknown>>;
  const c = (r['consent'] ?? {}) as Readonly<Record<string, unknown>>;
  const good = r['format'] === VOICE_FORMAT && text(r['account']) && typeof r['speakerId'] === 'string' && /^vp-[0-9a-f]{32}$/.test(r['speakerId'])
    && text(r['modelId']) && instant(r['enrolledAt']) && text(c['purpose']) && text(c['evidenceRef']) && instant(c['grantedAt'])
    && instant(c['expiresAt']) && Number.isSafeInteger(r['failures']) && (r['failures'] as number) >= 0
    && (r['lockedUntil'] === null || instant(r['lockedUntil']));
  return good ? ok(r as unknown as VoiceRecord) : refuse('A200', '/voice');
}

/** True while the record's consent is in force at `nowMs`. */
export const consentActive = (rec: VoiceRecord, nowMs: number): boolean =>
  Date.parse(rec.consent.grantedAt) <= nowMs && nowMs < Date.parse(rec.consent.expiresAt);

/** Refuses engines that break their contracts, or that are online when the owner has not allowed it. */
export function checkEngines(engines: VoiceEngines, allowOnline: boolean): Result<true> {
  if (speakerContractProblems(engines?.speaker?.engine).length > 0 || speechContractProblems(engines?.speech?.engine).length > 0) {
    return refuse('V111', '/engines', 'an engine does not meet its contract');
  }
  if (!engines.speaker.engine.formats.includes('wav') || !engines.speech.engine.formats.includes('wav')) {
    return refuse('V111', '/engines', 'both engines must take wav audio');
  }
  const online = [engines.speaker.engine, engines.speech.engine].filter((e) => e.location !== 'local');
  return online.length > 0 && !allowOnline ? refuse('V110', '/engines') : ok(true);
}
