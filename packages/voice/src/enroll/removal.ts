// Copyright (c) 2026 G-ynthetic Labs LLC. All rights reserved.
// Proprietary and confidential. Trade secret of G-ynthetic Labs LLC. Unauthorized copying, use or disclosure is prohibited. See LICENSE.
/**
 * Removing a voice: when the person withdraws consent, when the consent's retention date passes, or when the account
 * is gone. The voiceprint is deleted from the speaker engine first and the record second, so a record never points
 * at nothing while a voiceprint is still kept.
 *
 * Spec: docs/design.md § Voice sign-in › Removal and retention · Voice-Analyzer docs/PRIVACY.md (deletion)
 * Source of truth: the product's sealed store (`voice-…`, `vch-…`); the speaker engine's store
 * @feature accounts-voice
 * @address voice.enroll.removal
 *
 * How it works. `forgetVoice` reads the record (V200 when there is none) and, inside one audited change, asks the
 * engine to forget the voiceprint. An engine that says it holds no such voiceprint counts as already deleted; any
 * other engine failure keeps the record so the deletion can be tried again (V111). Then the record and any waiting
 * challenge are removed. `purgeVoices` runs `forgetVoice` for every record whose consent has ended or whose account
 * no longer exists, and lists the accounts it removed and the ones it could not; the product runs it on a schedule.
 */
import { type Documents, type Result, ok, refuse } from '@accounts/core';
import { codeForFault } from '../setup/codes.ts';
import type { VoiceDeps } from './enrollment.ts';
import { type VoiceRecord, consentActive, parseVoiceRecord, recordName } from './record.ts';

/** The store name of an account's waiting challenge. */
export const challengeName = (account: string): string => `vch-${account.replace(/^acct-/, '')}`;

/** What removal needs: the store and audit log, and the speaker engine. No settings: deleting never waits on them. */
export type RemovalDeps = Pick<VoiceDeps, 'docs' | 'engines'>;

/** Reads an account's voice record, or V200. */
export function readRecord(docs: Documents, account: string): Result<VoiceRecord> {
  const name = recordName(account);
  return docs.has(name) ? docs.read(name, parseVoiceRecord) : refuse('V200', '/voice');
}

/** Deletes an account's voiceprint and its record. */
export async function forgetVoice(deps: RemovalDeps, account: string, action = 'voice-forget'): Promise<Result<true>> {
  const rec = readRecord(deps.docs, account);
  if (!rec.ok) return deps.docs.refused(action, account, rec);
  return deps.docs.changeAsync(action, account, async () => {
    try {
      await deps.engines.speaker.engine.forget({ ...deps.engines.speaker.ctx, speakerId: rec.value.speakerId });
    } catch (err) {
      const code = codeForFault(err);
      if (code !== 'V200') return refuse(code === 'V203' ? 'V111' : code, '/voice');
    }
    if (deps.docs.has(challengeName(account))) {
      const c = deps.docs.remove(challengeName(account));
      if (!c.ok) return c;
    }
    return deps.docs.remove(recordName(account));
  });
}

/** What a purge did. */
export interface PurgeReport {
  readonly removed: readonly string[];
  readonly failed: readonly { readonly account: string; readonly codes: readonly string[] }[];
}

/** Removes every voice whose consent has ended or whose account is gone (`isAccount` says which accounts exist). */
export async function purgeVoices(deps: RemovalDeps, isAccount: (account: string) => boolean): Promise<Result<PurgeReport>> {
  const now = deps.docs.clock.now();
  const removed: string[] = [];
  const failed: { account: string; codes: string[] }[] = [];
  for (const name of deps.docs.list('voice-')) {
    const rec = deps.docs.read(name, parseVoiceRecord);
    if (!rec.ok) {
      failed.push({ account: name, codes: rec.issues.map((i) => i.code) });
      continue;
    }
    const { account } = rec.value;
    if (consentActive(rec.value, now) && isAccount(account)) continue;
    const r = await forgetVoice(deps, account, 'voice-purge');
    if (r.ok) removed.push(account);
    else failed.push({ account, codes: r.issues.map((i) => i.code) });
  }
  return ok(Object.freeze({ removed: Object.freeze(removed), failed: Object.freeze(failed) }));
}
