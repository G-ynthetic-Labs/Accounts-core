// Copyright (c) 2026 G-ynthetic Labs LLC. All rights reserved.
// Proprietary and confidential. Trade secret of G-ynthetic Labs LLC. Unauthorized copying, use or disclosure is prohibited. See LICENSE.
/**
 * The check part of voice sign-in: challenges, the decision and pause, the recording check, and the voice factor a
 * product uses.
 *
 * Spec: docs/design.md § Voice sign-in
 * Source of truth: the files it re-exports
 * @feature accounts-voice
 */
export { issueChallenge, takeChallenge } from './challenge.ts';
export type { IssuedChallenge } from './challenge.ts';
export { decideVoice, isPaused, afterCheck, SPOOF_AGGREGATIONS, readSpoofSettings, decideSpoof } from './decide.ts';
export type { SpoofAggregation, SpoofScore, SpoofSettings } from './decide.ts';
export { VoiceFactor } from './voice-factor.ts';
export type { VoiceAccounts, VoiceFactorOptions, VoiceVerified } from './voice-factor.ts';
