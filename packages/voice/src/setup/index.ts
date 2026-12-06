// Copyright (c) 2026 G-ynthetic Labs LLC. All rights reserved.
// Proprietary and confidential. Trade secret of G-ynthetic Labs LLC. Unauthorized copying, use or disclosure is prohibited. See LICENSE.
/**
 * The setup part of voice sign-in: the owner's settings, the codes, and the engine types from adapter-lib.
 *
 * Spec: docs/design.md § Voice sign-in
 * Source of truth: the files it re-exports
 * @feature accounts-voice
 */
export { VOICE_CODES, voiceMeaning, codeForFault } from './codes.ts';
export type { VoiceCode, VoiceMeaning } from './codes.ts';
export { readVoiceSettings } from './settings.ts';
export type { VoiceSettings } from './settings.ts';
