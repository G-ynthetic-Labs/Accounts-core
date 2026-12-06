// Copyright (c) 2026 G-ynthetic Labs LLC. All rights reserved.
// Proprietary and confidential. Trade secret of G-ynthetic Labs LLC. Unauthorized copying, use or disclosure is prohibited. See LICENSE.
/**
 * The enrollment part of voice sign-in: the kept record, enrolling with consent, and removal and retention.
 *
 * Spec: docs/design.md § Voice sign-in
 * Source of truth: the files it re-exports
 * @feature accounts-voice
 */
export { VOICE_FORMAT, recordName, newSpeakerId, parseVoiceRecord, consentActive, checkEngines } from './record.ts';
export type { VoiceRecord, VoiceEngines } from './record.ts';
export { enrollVoice, trainVoice, voiceView } from './enrollment.ts';
export type { VoiceDeps, VoiceTrained, VoiceView } from './enrollment.ts';
export { challengeName, readRecord, forgetVoice, purgeVoices } from './removal.ts';
export type { RemovalDeps, PurgeReport } from './removal.ts';
