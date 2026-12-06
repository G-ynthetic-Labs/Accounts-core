// Copyright (c) 2026 G-ynthetic Labs LLC. All rights reserved.
// Proprietary and confidential. Trade secret of G-ynthetic Labs LLC. Unauthorized copying, use or disclosure is prohibited. See LICENSE.
/**
 * Voice challenges: before each check the person is shown a fresh random string of digits to read aloud, so a
 * recording of their voice made earlier cannot answer it. A challenge works once and only for a short time.
 *
 * Spec: docs/design.md § Voice sign-in › Challenges · adapter-lib liveness/challenge.js (text-prompted verification)
 * Source of truth: the product's sealed store (one `vch-…` item per account); the owner's `challengeDigits` and
 * `challengeSeconds`
 * @feature accounts-voice
 * @address voice.verify.challenge
 *
 * How it works. `issueChallenge` makes the digits with adapter-lib's `makeDigitChallenge` (a cryptographic random
 * source) and keeps them, sealed, with the time they end; a new challenge replaces any waiting one, so an account
 * has at most one. The person is shown `display` (digits) and may be read `spoken` (words). `takeChallenge` removes
 * the waiting challenge before anything is scored, so it is used once whether the check passes or not: none waiting
 * is V300, one past its end is V301.
 */
import { type Documents, type Result, anyObject, iso, ok, refuse } from '@accounts/core';
import { makeDigitChallenge } from 'adapter-lib/liveness';
import { challengeName } from '../enroll/removal.ts';
import type { VoiceSettings } from '../setup/settings.ts';

const FORMAT = 'accounts-voice-challenge/1';

/** What the person is shown. The digits are the answer, so a product shows them only to the person signing in. */
export interface IssuedChallenge {
  readonly display: string;
  readonly spoken: string;
  readonly endsAt: string;
}

/** Makes and keeps a new challenge for `account`, replacing any waiting one. */
export function issueChallenge(docs: Documents, settings: VoiceSettings, account: string): Result<IssuedChallenge> {
  return docs.change('voice-challenge', account, () => {
    const c = makeDigitChallenge({ length: settings.challengeDigits });
    const now = docs.clock.now();
    const endsAt = iso(now + settings.challengeSeconds * 1000);
    const w = docs.write(challengeName(account), { format: FORMAT, account, expected: c.expected, issuedAt: iso(now), endsAt });
    return w.ok ? ok(Object.freeze({ display: c.display, spoken: c.spoken, endsAt })) : w;
  });
}

/** Removes the waiting challenge and gives its digits, or why there is none to answer. */
export function takeChallenge(docs: Documents, account: string): Result<{ readonly kind: 'digits'; readonly expected: string }> {
  const name = challengeName(account);
  if (!docs.has(name)) return refuse('V300', '/challenge');
  const read = docs.read(name, anyObject);
  const removed = docs.remove(name);
  if (!removed.ok) return removed;
  if (!read.ok) return read;
  const { format, account: owner, expected, endsAt } = read.value;
  if (format !== FORMAT || owner !== account || typeof expected !== 'string' || !/^[0-9]+$/.test(expected) || typeof endsAt !== 'string') {
    return refuse('A200', '/challenge');
  }
  if (!(Date.parse(endsAt) > docs.clock.now())) return refuse('V301', '/challenge');
  return ok(Object.freeze({ kind: 'digits', expected }));
}
