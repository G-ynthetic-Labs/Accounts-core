// Copyright (c) 2026 G-ynthetic Labs LLC. All rights reserved.
// Proprietary and confidential. Trade secret of G-ynthetic Labs LLC. Unauthorized copying, use or disclosure is prohibited. See LICENSE.
/**
 * Types for the speaker engine contract, the speech engine contract and voice liveness evidence, which adapter-lib
 * ships as plain JavaScript (no build step, no types).
 *
 * Spec: vendor/adapter-lib/providers/contract/speaker.js, providers/contract/speech.js, liveness/ (declared unchanged)
 * Source of truth: adapter-lib, pinned as the submodule vendor/adapter-lib
 * @feature accounts-voice
 * @address voice.setup.types
 *
 * How it works. Declares only what this package uses. The checks and the evidence run in adapter-lib's code, never
 * copied here.
 */
declare module 'adapter-lib/speaker-contract' {
  /** Where an engine sends audio and keeps voiceprints. */
  export type EngineLocation = 'local' | 'online';

  /** A speaker verification engine (the contract's shape). Its calls take the context the host builds. */
  export interface SpeakerEngine {
    readonly id: string;
    readonly label: string;
    readonly kind: 'speaker-engine' | 'test';
    readonly location: EngineLocation;
    readonly formats: readonly string[];
    enroll(ctx: Readonly<Record<string, unknown>>): Promise<{ readonly speakerId: string; readonly modelId: string; readonly samples: number }>;
    addSamples(ctx: Readonly<Record<string, unknown>>): Promise<{ readonly speakerId: string; readonly modelId: string; readonly samples: number }>;
    verify(ctx: Readonly<Record<string, unknown>>): Promise<{ readonly speakerId: string; readonly score: number }>;
    forget(ctx: Readonly<Record<string, unknown>>): Promise<{ readonly speakerId: string }>;
  }

  export function speakerContractProblems(engine: unknown): string[];
}

declare module 'adapter-lib/speech-contract' {
  /** A speech-to-text engine (the contract's shape). */
  export interface SpeechEngine {
    readonly id: string;
    readonly label: string;
    readonly kind: 'speech-engine' | 'test';
    readonly location: 'local' | 'online';
    readonly formats: readonly string[];
    transcribe(ctx: Readonly<Record<string, unknown>>): Promise<unknown>;
  }

  export function speechContractProblems(engine: unknown): string[];
}

declare module 'adapter-lib/liveness' {
  import type { SpeakerEngine } from 'adapter-lib/speaker-contract';
  import type { SpeechEngine } from 'adapter-lib/speech-contract';

  /** A digit challenge the person reads aloud. */
  export interface DigitChallenge {
    readonly kind: 'digits';
    readonly expected: string;
    readonly display: string;
    readonly spoken: string;
  }

  /** How well a transcript answers a challenge (the digit error rate), without a decision. */
  export interface ChallengeScore {
    readonly expected: string;
    readonly heard: string;
    readonly distance: number;
    readonly errorRate: number;
    readonly exact: boolean;
  }

  /** The evidence for one attempt: a speaker score and a challenge answer from the same clip. */
  export interface VoiceEvidence {
    readonly speakerId: string;
    readonly score: number;
    readonly challenge: ChallengeScore;
    readonly transcript: string;
    readonly durationMs: number | null;
    readonly locations: { readonly speaker: string; readonly speech: string };
  }

  export const DIGIT_HINT: string;
  export function makeDigitChallenge(o: { readonly length: number; readonly random?: (max: number) => number }): DigitChallenge;
  export function scoreChallenge(challenge: Pick<DigitChallenge, 'kind' | 'expected'>, transcript: string): ChallengeScore;
  export function collectVoiceEvidence(o: {
    readonly speaker: { readonly engine: SpeakerEngine; readonly ctx: Readonly<Record<string, unknown>> };
    readonly speech: { readonly engine: SpeechEngine; readonly ctx: Readonly<Record<string, unknown>> };
    readonly audio: Uint8Array;
    readonly format?: string;
    readonly challenge: Pick<DigitChallenge, 'kind' | 'expected'>;
  }): Promise<VoiceEvidence>;
}

declare module 'adapter-lib/speaker' {
  import type { SpeakerEngine } from 'adapter-lib/speaker-contract';
  /** The deterministic test speaker engine (no program). */
  export const testSpeakerEngine: SpeakerEngine;
}

declare module 'adapter-lib/speech' {
  import type { SpeechEngine } from 'adapter-lib/speech-contract';
  /** The deterministic test speech engine (no program). */
  export const testSpeechEngine: SpeechEngine;
}
