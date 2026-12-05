// Copyright (c) 2026 G-ynthetic Labs LLC. All rights reserved.
// Proprietary and confidential. Trade secret of G-ynthetic Labs LLC. Unauthorized copying, use or disclosure is prohibited. See LICENSE.
/**
 * The voice check a product uses: a person who has already signed in another way enrolls their voice, and later
 * confirms it is them by reading a fresh challenge aloud. It is an extra check, never a way in on its own: every
 * call needs an open session, and a check that passes opens nothing, it only says the voice matched. It is not an
 * authenticator under NIST SP 800-63B-4, which says biometric comparison based on voice shall not be used (§ 3.2.3.2),
 * so it never counts towards an authentication assurance level. It is for private, non-government apps only.
 *
 * Spec: docs/design.md § Voice sign-in · D-145, D-208 (a person decides)
 * Source of truth: the product's sealed store and audit log; the owner's settings (`voice`); the product's engines
 * @feature accounts-voice
 * @address voice.verify.voice-factor
 *
 * How it works. Every call takes the session token first and checks it, then who is acting (only a person enrolls, trains,
 * removes, asks for a challenge or is checked; a purge may also be run by the system on a schedule, because deleting
 * on time is required), then the owner's settings and the engines (contract, and audio stays on this computer unless
 * the owner allows otherwise). `check` refuses while paused (V302) or when consent has ended (V203), then, in one
 * audited change: takes the waiting challenge (so it works once), sends the one clip to both engines through
 * adapter-lib's `collectVoiceEvidence`, decides with the owner's numbers, and keeps the count of checks that did not
 * pass. Audio that cannot be used (V202) counts as a check that did not pass; an engine that fails (V111), a
 * voiceprint the engine no longer holds (V111) and consent the engine says has ended (V203) are not counted against
 * the person. Any other error is a bug: it is recorded as refused (A400) and thrown. Scores and transcripts are never returned or
 * written to the audit log; only codes are.
 */
import { type Actor, type AuditLog, type Clock, Documents, type RawSettings, type Result, type Vault, iso, ok, personOnly, refuse, systemClock } from '@accounts/core';
import { collectVoiceEvidence } from 'adapter-lib/liveness';
import { type VoiceDeps, type VoiceTrained, type VoiceView, enrollVoice, trainVoice, voiceView } from '../enroll/enrollment.ts';
import { type VoiceEngines, checkEngines, consentActive, recordName } from '../enroll/record.ts';
import { type PurgeReport, forgetVoice, purgeVoices, readRecord } from '../enroll/removal.ts';
import { codeForFault } from '../setup/codes.ts';
import { readVoiceSettings } from '../setup/settings.ts';
import { type IssuedChallenge, issueChallenge, takeChallenge } from './challenge.ts';
import { afterCheck, decideVoice, isPaused } from './decide.ts';

/**
 * Who is signed in, and which accounts exist. Accounts-core's `Accounts` fits as it is; a service that checks voices
 * for another product's people gives its own sessions (Accounts-core's `Sessions`) and its own list of people.
 */
export interface VoiceAccounts {
  readonly sessions: { validate(token: unknown): Result<string> };
  has(account: string): boolean;
}

export interface VoiceFactorOptions {
  readonly accounts: VoiceAccounts;
  readonly store: Vault;
  readonly auditLog: AuditLog;
  readonly settings: RawSettings;
  readonly engines: VoiceEngines;
  readonly clock?: Clock;
}

/** A check that passed: which account, and when. Nothing about the score. */
export interface VoiceVerified {
  readonly account: string;
  readonly verifiedAt: string;
}

export class VoiceFactor {
  readonly #accounts: VoiceAccounts;
  readonly #docs: Documents;
  readonly #settings: RawSettings;
  readonly #engines: VoiceEngines;

  constructor(o: VoiceFactorOptions) {
    this.#accounts = o.accounts;
    this.#docs = new Documents(o.store, o.auditLog, o.clock ?? systemClock);
    this.#settings = o.settings;
    this.#engines = o.engines;
  }

  /** The session's account, the person, the settings and the engines, in that order; or the first refusal. */
  #ready(action: string, token: unknown, actor: Actor | null): Result<{ account: string; deps: VoiceDeps }> {
    const account = this.#accounts.sessions.validate(token);
    if (!account.ok) return account;
    if (actor !== null) {
      const who = personOnly(actor);
      if (!who.ok) return this.#docs.refused(action, account.value, who);
    }
    const settings = readVoiceSettings(this.#settings);
    if (!settings.ok) return this.#docs.refused(action, account.value, settings);
    const engines = checkEngines(this.#engines, settings.value.allowOnlineEngines);
    if (!engines.ok) return this.#docs.refused(action, account.value, engines);
    return ok({ account: account.value, deps: { docs: this.#docs, settings: settings.value, engines: this.#engines } });
  }

  /** Enrolls the signed-in person's voice from WAV clips, under the signed consent kept at `evidenceRef`. */
  async enroll(token: unknown, actor: Actor, samples: readonly Uint8Array[], evidenceRef: unknown): Promise<Result<VoiceView>> {
    const r = this.#ready('voice-enroll', token, actor);
    return r.ok ? enrollVoice(r.value.deps, r.value.account, samples, evidenceRef) : r;
  }

  /** Adds recordings to the signed-in person's enrolled voice; they may train as often as they like. */
  async train(token: unknown, actor: Actor, samples: readonly Uint8Array[]): Promise<Result<VoiceTrained>> {
    const r = this.#ready('voice-train', token, actor);
    return r.ok ? trainVoice(r.value.deps, r.value.account, samples) : r;
  }

  /** What a screen may show about the signed-in account's voice. */
  status(token: unknown): Result<VoiceView> {
    const account = this.#accounts.sessions.validate(token);
    if (!account.ok) return account;
    const rec = readRecord(this.#docs, account.value);
    return rec.ok ? ok(voiceView(rec.value, this.#docs.clock.now())) : rec;
  }

  /** Removes the signed-in person's voice (withdrawing consent). */
  async forget(token: unknown, actor: Actor): Promise<Result<true>> {
    const account = this.#accounts.sessions.validate(token);
    if (!account.ok) return account;
    const who = personOnly(actor);
    if (!who.ok) return this.#docs.refused('voice-forget', account.value, who);
    return forgetVoice({ docs: this.#docs, engines: this.#engines }, account.value);
  }

  /** Removes every voice whose consent has ended or whose account is gone; a person or the system's schedule runs it. */
  async purge(actor: Actor): Promise<Result<PurgeReport>> {
    if (actor?.kind !== 'system') {
      const who = personOnly(actor);
      if (!who.ok) return this.#docs.refused('voice-purge', null, who);
    }
    return purgeVoices({ docs: this.#docs, engines: this.#engines }, (account) => this.#accounts.has(account));
  }

  /** A fresh challenge for the signed-in person to read aloud. */
  startChallenge(token: unknown, actor: Actor): Result<IssuedChallenge> {
    const r = this.#ready('voice-challenge', token, actor);
    if (!r.ok) return r;
    const { account, deps } = r.value;
    const rec = readRecord(this.#docs, account);
    if (!rec.ok) return this.#docs.refused('voice-challenge', account, rec);
    const now = this.#docs.clock.now();
    if (isPaused(rec.value, now)) return this.#docs.refused('voice-challenge', account, refuse('V302', '/voice'));
    if (!consentActive(rec.value, now)) return this.#docs.refused('voice-challenge', account, refuse('V203', '/voice'));
    return issueChallenge(this.#docs, deps.settings, account);
  }

  /** Checks one WAV clip of the signed-in person reading the waiting challenge. */
  async check(token: unknown, actor: Actor, audio: Uint8Array): Promise<Result<VoiceVerified>> {
    const r = this.#ready('voice-check', token, actor);
    if (!r.ok) return r;
    const { account, deps } = r.value;
    const rec = readRecord(this.#docs, account);
    if (!rec.ok) return this.#docs.refused('voice-check', account, rec);
    if (isPaused(rec.value, this.#docs.clock.now())) return this.#docs.refused('voice-check', account, refuse('V302', '/voice'));
    if (!consentActive(rec.value, this.#docs.clock.now())) return this.#docs.refused('voice-check', account, refuse('V203', '/voice'));
    return this.#docs.changeAsync('voice-check', account, async () => {
      const challenge = takeChallenge(this.#docs, account);
      if (!challenge.ok) return challenge;
      let evidence;
      try {
        evidence = await collectVoiceEvidence({
          speaker: { engine: deps.engines.speaker.engine, ctx: { ...deps.engines.speaker.ctx, speakerId: rec.value.speakerId, threshold: deps.settings.threshold } },
          speech: deps.engines.speech, audio, challenge: challenge.value,
        });
      } catch (err) {
        if (err instanceof TypeError) return this.#keep(rec.value, refuse('V202', '/audio'), deps, account);
        const code = codeForFault(err);
        if (code !== 'V202') return refuse(code === 'V203' ? 'V203' : 'V111', '/voice');
        return this.#keep(rec.value, refuse('V202', '/audio'), deps, account);
      }
      return this.#keep(rec.value, decideVoice(evidence, rec.value, deps.settings), deps, account);
    });
  }

  #keep(rec: Parameters<typeof afterCheck>[0], decided: Result<true>, deps: VoiceDeps, account: string): Result<VoiceVerified> {
    const now = this.#docs.clock.now();
    const { next, result } = afterCheck(rec, decided, deps.settings, now);
    const w = this.#docs.write(recordName(account), next);
    if (!w.ok) return w;
    return result.ok ? ok(Object.freeze({ account, verifiedAt: iso(now) })) : result;
  }
}
