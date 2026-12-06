// Copyright (c) 2026 G-ynthetic Labs LLC. All rights reserved.
// Proprietary and confidential. Trade secret of G-ynthetic Labs LLC. Unauthorized copying, use or disclosure is prohibited. See LICENSE.
/**
 * The voice sign-in code catalogue: every code the voice factor gives, in plain words a person can read. A code
 * never carries a score, a transcript, the challenge digits or anything else that would help someone imitate a voice.
 *
 * Spec: docs/design.md § Voice sign-in › Codes
 * Source of truth: this file (`VOICE_CODES`)
 * @feature accounts-voice
 * @address voice.setup.codes
 *
 * How it works. V1xx is a setting or an engine, V2xx enrollment and consent, V3xx a challenge or a check. V310, V311,
 * V312 and V313 (the recording check) say the same words on purpose: a person is told only that the check did not
 * pass, so an imitator cannot learn which part failed. The audit log keeps the exact code for the owner. `voiceMeaning` looks a code up; an
 * unknown code is a bug, so it throws.
 */
import { AccountsError } from '@accounts/core';

export interface VoiceMeaning {
  readonly says: string;
}

const NOT_PASSED = 'The voice check did not pass. Please try again with a new challenge.';

export const VOICE_CODES = Object.freeze({
  V100: { says: 'Voice sign-in is turned off here.' },
  V101: { says: 'A voice sign-in setting is outside what it may be.' },
  V110: { says: 'This voice check would send audio off this computer, and the owner has not allowed that.' },
  V111: { says: 'The voice engine on this computer could not be used just now; nothing was changed.' },
  V112: { says: 'The recording check gave a score that cannot be compared with the owner\'s setting; nothing was changed.' },
  V200: { says: 'There is no voice enrolled for this account.' },
  V201: { says: 'A voice is already enrolled for this account; remove it first to enroll again.' },
  V202: { says: 'The recordings could not be used. Please record them again in a quiet place.' },
  V203: { says: 'The consent for voice sign-in has ended, so the voice is no longer used.' },
  V204: { says: 'Where the signed consent for voice sign-in is kept was not given.' },
  V300: { says: 'There is no voice challenge waiting; please ask for a new one.' },
  V301: { says: 'The voice challenge has ended; please ask for a new one.' },
  V302: { says: 'Too many voice checks did not pass; voice sign-in is paused for a while.' },
  V310: { says: NOT_PASSED },
  V311: { says: NOT_PASSED },
  V312: { says: NOT_PASSED },
  V313: { says: NOT_PASSED },
} satisfies Record<string, VoiceMeaning>);

export type VoiceCode = keyof typeof VOICE_CODES;

/** The meaning of a voice code; an unknown code is a bug. */
export function voiceMeaning(code: string): VoiceMeaning {
  const m = (VOICE_CODES as Readonly<Record<string, VoiceMeaning>>)[code];
  if (m === undefined) throw new AccountsError('V-CODE-UNKNOWN', `unknown voice code ${code}`);
  return m;
}

/** What an engine failure means for a person: adapter-lib's fault code and kind mapped to a voice code. */
export function codeForFault(err: unknown): VoiceCode {
  const f = err !== null && typeof err === 'object' ? (err as { name?: unknown; code?: unknown; detail?: { kind?: unknown } | null }) : {};
  if (f.name !== 'ProviderFault') throw err;
  const kind = f.detail?.kind;
  if (kind === 'consent') return 'V203';
  if (kind === 'audio' || kind === 'enrollment') return 'V202';
  if (f.code === 'not-found' && kind === 'store') return 'V200';
  return 'V111';
}
