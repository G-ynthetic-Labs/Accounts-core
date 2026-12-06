// Copyright (c) 2026 G-ynthetic Labs LLC. All rights reserved.
// Proprietary and confidential. Trade secret of G-ynthetic Labs LLC. Unauthorized copying, use or disclosure is prohibited. See LICENSE.
/**
 * Tests of voice sign-in: the owner's settings, who may act, enrollment with consent, single-use challenges, the
 * decision and the pause, engine failures, removal and retention, and what the audit log never holds. SIMULATED:
 * adapter-lib's deterministic test speaker engine and a scripted speech engine; synthetic `.test` people only.
 *
 * Spec: docs/design.md § Voice sign-in
 * Source of truth: packages/voice/src
 * @feature accounts-voice
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Accounts, type Actor, type AuditEvent, Documents, MemoryAuditLog, MemoryVault, PERSON, type Result, Sessions, steppingClock } from '@accounts/core';
import { testSpeakerEngine } from 'adapter-lib/speaker';
import { scoreChallenge } from 'adapter-lib/liveness';
import { testSpeechEngine } from 'adapter-lib/speech';
import { VOICE_CODES, VoiceFactor, type VoiceEngines, decideSpoof, readSpoofSettings, readVoiceSettings, voiceMeaning } from '../src/index.ts';

const T0 = Date.parse('2026-12-05T12:00:00Z');
const VOICE = {
  enabled: true, threshold: 0.5, challengeDigits: 6, challengeSeconds: 120, maxDigitErrors: 1, minSpeechMs: 1500,
  lockoutThreshold: 3, lockoutMinutes: 15, retentionDays: 365, consentPurpose: 'Signing in to Example App with your voice', allowOnlineEngines: false,
};
const SETTINGS = { sessions: { sessionMinutes: 600 }, voice: VOICE };
const ASSISTANT: Actor = { kind: 'assistant' };
const SYSTEM: Actor = { kind: 'system' };
const ada = { provider: 'google', sub: 'sim-sub-2001', email: 'ada@example.test', email_verified: true } as const;
let stores = 0;

/** A 16 kHz mono 16-bit WAV of `ms` of silence carrying the test engine's voice tag in a LIST chunk. */
function wav(ms: number, voice = 'voice:ada'): Uint8Array {
  const data = Buffer.alloc((32000 * ms) / 1000);
  const tag = Buffer.from(voice.length % 2 ? `${voice} ` : voice);
  const fmt = Buffer.alloc(24);
  fmt.write('fmt ', 0); fmt.writeUInt32LE(16, 4); fmt.writeUInt16LE(1, 8); fmt.writeUInt16LE(1, 10);
  fmt.writeUInt32LE(16000, 12); fmt.writeUInt32LE(32000, 16); fmt.writeUInt16LE(2, 20); fmt.writeUInt16LE(16, 22);
  const list = Buffer.concat([Buffer.from('LIST'), Buffer.alloc(4), tag]);
  list.writeUInt32LE(tag.length, 4);
  const head = Buffer.alloc(8); head.write('data', 0); head.writeUInt32LE(data.length, 4);
  const body = Buffer.concat([Buffer.from('WAVE'), fmt, list, head, data]);
  const riff = Buffer.alloc(8); riff.write('RIFF', 0); riff.writeUInt32LE(body.length, 4);
  return new Uint8Array(Buffer.concat([riff, body]));
}

function setup(settings: Readonly<Record<string, unknown>> = SETTINGS, over: Partial<VoiceEngines> = {}) {
  const store = new MemoryVault();
  const auditLog = new MemoryAuditLog<AuditEvent>();
  const clock = steppingClock(T0, 0);
  const accounts = new Accounts({ store, auditLog, settings, clock });
  const said = { text: '' };
  const speech = { ...testSpeechEngine, async transcribe() { return { text: said.text, durationMs: 2000 }; } };
  const engines: VoiceEngines = {
    speaker: { engine: testSpeakerEngine, ctx: { store: `voice-test-${(stores += 1)}` } },
    speech: { engine: speech, ctx: {} },
    ...over,
  };
  const voice = new VoiceFactor({ accounts, store, auditLog, settings, engines, clock });
  const signedIn = accounts.signIn(ada, PERSON, { create: true });
  if (!signedIn.ok) assert.fail(JSON.stringify(signedIn.issues));
  return { store, auditLog, clock, accounts, voice, said, engines, token: signedIn.value.session.token, account: signedIn.value.account.id };
}
const value = <T>(r: Result<T>): T => {
  if (!r.ok) assert.fail(`expected ok, got ${JSON.stringify(r.issues)}`);
  return r.value;
};
const codes = (r: Result<unknown>): string[] => (r.ok ? [] : r.issues.map((i) => i.code));
const clips = [wav(3000), wav(3000), wav(3000)];

test('VOI-T001 every voice code has plain words; settings refuse until the owner sets them all', () => {
  for (const code of Object.keys(VOICE_CODES)) assert.ok(voiceMeaning(code).says.endsWith('.'), code);
  assert.equal(voiceMeaning('V310').says, voiceMeaning('V311').says);
  assert.equal(voiceMeaning('V311').says, voiceMeaning('V312').says);
  assert.throws(() => voiceMeaning('V999'), /unknown voice code/);
  assert.deepEqual(codes(readVoiceSettings({})), ['V100']);
  const none = readVoiceSettings({ voice: { enabled: true } });
  assert.deepEqual(codes(none), ['A100', 'A100', 'A100', 'A100', 'A100']);
  assert.ok(!none.ok && (none.issues[0]?.detail ?? '').includes('challengeDigits') && (none.issues[0]?.detail ?? '').includes('retentionDays'));
  for (const [k, v] of [['threshold', 1], ['threshold', '0.5'], ['maxDigitErrors', -1], ['maxDigitErrors', 6], ['allowOnlineEngines', 'no'], ['consentPurpose', '  ']] as const) {
    assert.deepEqual(codes(readVoiceSettings({ voice: { ...VOICE, [k]: v } })), ['V101'], `${k}=${String(v)}`);
  }
  assert.equal(value(readVoiceSettings({ voice: { ...VOICE, maxDigitErrors: 0 } })).maxDigitErrors, 0);
});

test('VOI-T002 only a person with an open session acts; consent is required; audio never leaves unless allowed', async () => {
  const { voice, token } = setup();
  assert.deepEqual(codes(await voice.enroll('not-a-session', PERSON, clips, 'consent-doc-1')), ['A300']);
  assert.deepEqual(codes(await voice.enroll(token, ASSISTANT, clips, 'consent-doc-1')), ['A110']);
  assert.deepEqual(codes(await voice.enroll(token, PERSON, clips, '  ')), ['V204']);
  assert.deepEqual(codes(await voice.enroll(token, PERSON, [], 'consent-doc-1')), ['V202']);
  let sent = false;
  const online = { ...testSpeakerEngine, location: 'online' as const, async enroll() { sent = true; return { speakerId: 'x', modelId: 'm', samples: 1 }; } };
  const off = setup(SETTINGS, { speaker: { engine: online, ctx: { store: 'online' } } });
  assert.deepEqual(codes(await off.voice.enroll(off.token, PERSON, clips, 'consent-doc-1')), ['V110']);
  assert.equal(sent, false, 'no audio was sent');
  const broken = setup(SETTINGS, { speaker: { engine: { id: 'x' } as never, ctx: {} } });
  assert.deepEqual(codes(await broken.voice.enroll(broken.token, PERSON, clips, 'consent-doc-1')), ['V111']);
  assert.deepEqual(codes(voice.startChallenge(token, ASSISTANT)), ['A110']);
  assert.deepEqual(codes(await voice.check(token, ASSISTANT, wav(2000))), ['A110']);
});

test('VOI-T003 enroll, read the challenge, pass; the voiceprint id says nothing about the account', async () => {
  const { voice, token, account, said, store, auditLog } = setup();
  const view = value(await voice.enroll(token, PERSON, clips, 'consent-doc-1'));
  assert.equal(view.consentEndsAt, new Date(T0 + 365 * 86_400_000).toISOString());
  assert.deepEqual(codes(await voice.enroll(token, PERSON, clips, 'consent-doc-1')), ['V201']);
  assert.deepEqual(value(voice.status(token)), view);
  const kept = store.names().find((n) => n.startsWith('voice-'));
  assert.equal(kept, `voice-${account.slice(5)}`);
  const c = value(voice.startChallenge(token, PERSON));
  assert.match(c.display, /^\d( \d){5}$/);
  said.text = `${c.spoken}.`;
  assert.deepEqual(value(await voice.check(token, PERSON, wav(2000))), { account, verifiedAt: new Date(T0).toISOString() });
  const log = JSON.stringify(auditLog.entries());
  for (const secret of [c.display.replace(/ /g, ''), c.spoken, '0.9', 'vp-']) assert.ok(!log.includes(secret), `the audit log never holds ${secret}`);
  const actions = auditLog.entries().map((e) => `${e.body.action}:${e.body.stage}`).filter((a) => a.startsWith('voice'));
  assert.deepEqual(actions, ['voice-enroll:asked', 'voice-enroll:done', 'voice-enroll:refused', 'voice-challenge:asked', 'voice-challenge:done', 'voice-check:asked', 'voice-check:done']);
});

test('VOI-T004 a challenge works once, ends on time, and a new one replaces the old', async () => {
  const { voice, token, said, clock } = setup();
  value(await voice.enroll(token, PERSON, clips, 'consent-doc-1'));
  assert.deepEqual(codes(await voice.check(token, PERSON, wav(2000))), ['V300']);
  const first = value(voice.startChallenge(token, PERSON));
  const second = value(voice.startChallenge(token, PERSON));
  const close = scoreChallenge({ kind: 'digits', expected: second.display.replace(/ /g, '') }, first.spoken).distance <= VOICE.maxDigitErrors;
  said.text = close ? 'nothing' : first.spoken;
  assert.deepEqual(codes(await voice.check(token, PERSON, wav(2000))), ['V311'], 'the replaced challenge is not accepted');
  said.text = second.spoken;
  assert.deepEqual(codes(await voice.check(token, PERSON, wav(2000))), ['V300'], 'used once, pass or not');
  const third = value(voice.startChallenge(token, PERSON));
  said.text = third.spoken;
  clock.advance(121_000);
  assert.deepEqual(codes(await voice.check(token, PERSON, wav(2000))), ['V301']);
});

test('VOI-T005 another voice, wrong digits or a short clip do not pass; too many pause voice checks', async () => {
  const { voice, token, said, clock } = setup();
  value(await voice.enroll(token, PERSON, clips, 'consent-doc-1'));
  const attempt = async (audio: Uint8Array, answer: (spoken: string) => string) => {
    const c = value(voice.startChallenge(token, PERSON));
    said.text = answer(c.spoken);
    return voice.check(token, PERSON, audio);
  };
  assert.deepEqual(codes(await attempt(wav(2000, 'voice:eve'), (s) => s)), ['V310']);
  assert.deepEqual(codes(await attempt(wav(1000, 'voice:eve'), () => 'one two')), ['V312', 'V310', 'V311']);
  assert.ok(value(await attempt(wav(2000), (s) => s.split(' ').slice(1).join(' '))), 'one digit missed is within maxDigitErrors');
  assert.deepEqual(codes(await attempt(wav(2000), () => 'nine nine')), ['V311']);
  assert.deepEqual(codes(await attempt(wav(2000), () => 'nine nine')), ['V311']);
  assert.deepEqual(codes(await attempt(wav(2000), () => 'nine nine')), ['V311', 'V302']);
  assert.deepEqual(codes(voice.startChallenge(token, PERSON)), ['V302']);
  assert.ok(value(voice.status(token)).pausedUntil !== null);
  clock.advance(15 * 60_000 + 1);
  assert.ok(value(await attempt(wav(2000), (s) => s)));
});

test('VOI-T006 engine failures are not held against the person; ended consent stops checks', async () => {
  const failing = { ...testSpeechEngine, async transcribe(): Promise<unknown> { throw Object.assign(new Error('down'), { name: 'ProviderFault', code: 'server-error', detail: null }); } };
  const s = setup(SETTINGS, {});
  value(await s.voice.enroll(s.token, PERSON, clips, 'consent-doc-1'));
  const broken = new VoiceFactor({ accounts: s.accounts, store: s.store, auditLog: s.auditLog, settings: SETTINGS, clock: s.clock, engines: { ...s.engines, speech: { engine: failing, ctx: {} } } });
  for (let i = 0; i < 4; i += 1) {
    value(broken.startChallenge(s.token, PERSON));
    assert.deepEqual(codes(await broken.check(s.token, PERSON, wav(2000))), ['V111']);
  }
  assert.equal(value(s.voice.status(s.token)).pausedUntil, null);
  s.clock.advance(366 * 86_400_000);
  const again = value(s.accounts.signIn(ada, PERSON, { create: false })).session.token;
  assert.deepEqual(codes(s.voice.startChallenge(again, PERSON)), ['V203']);
});

test('VOI-T007 removal: the person withdraws, and a purge removes ended or orphaned voices', async () => {
  const s = setup();
  value(await s.voice.enroll(s.token, PERSON, clips, 'consent-doc-1'));
  assert.deepEqual(codes(await s.voice.forget(s.token, ASSISTANT)), ['A110']);
  value(s.voice.startChallenge(s.token, PERSON));
  value(await s.voice.forget(s.token, PERSON));
  assert.deepEqual(s.store.names().filter((n) => n.startsWith('voice-') || n.startsWith('vch-')), []);
  assert.deepEqual(codes(s.voice.status(s.token)), ['V200']);
  value(await s.voice.enroll(s.token, PERSON, clips, 'consent-doc-2'));
  assert.deepEqual(codes(await s.voice.purge(ASSISTANT)), ['A110']);
  assert.deepEqual(value(await s.voice.purge(SYSTEM)), { removed: [], failed: [] });
  s.clock.advance(365 * 86_400_000);
  assert.deepEqual(value(await s.voice.purge(SYSTEM)).removed, [s.account]);
  assert.deepEqual(s.store.names().filter((n) => n.startsWith('voice-')), []);
  const o = setup();
  value(await o.voice.enroll(o.token, PERSON, clips, 'consent-doc-3'));
  value(o.accounts.remove(o.token, PERSON));
  assert.deepEqual(value(await o.voice.purge(SYSTEM)).removed, [o.account], 'a voice whose account is gone is removed');
});

test('VOI-T008 a voiceprint is never kept without its record, and nothing changes when the audit log is down', async () => {
  const calls: string[] = [];
  const spy = {
    ...testSpeakerEngine,
    async enroll(ctx: Readonly<Record<string, unknown>>) { calls.push(`enroll ${String(ctx['speakerId'])}`); return testSpeakerEngine.enroll(ctx); },
    async forget(ctx: Readonly<Record<string, unknown>>) { calls.push(`forget ${String(ctx['speakerId'])}`); return testSpeakerEngine.forget(ctx); },
  };
  const s = setup(SETTINGS, { speaker: { engine: spy, ctx: { store: 'spy-store' } } });
  s.store.failNext();
  assert.deepEqual(codes(await s.voice.enroll(s.token, PERSON, clips, 'consent-doc-1')), ['A400']);
  assert.equal(calls.length, 2);
  assert.equal(calls[1], calls[0]?.replace('enroll', 'forget'), 'the new voiceprint was deleted again');
  value(await s.voice.enroll(s.token, PERSON, clips, 'consent-doc-1'));
  const d = setup();
  d.auditLog.goDown();
  assert.deepEqual(codes(await d.voice.enroll(d.token, PERSON, clips, 'consent-doc-1')), ['A402']);
  assert.deepEqual(d.store.names().filter((n) => n.startsWith('voice-')), []);
});

test('VOI-T009 training: the person adds recordings as often as they like; another voice, a pause or ended consent is refused', async () => {
  const s = setup();
  assert.deepEqual(codes(await s.voice.train(s.token, PERSON, [wav(3000)])), ['V200']);
  value(await s.voice.enroll(s.token, PERSON, clips, 'consent-doc-1'));
  assert.deepEqual(codes(await s.voice.train(s.token, ASSISTANT, [wav(3000)])), ['A110']);
  assert.deepEqual(codes(await s.voice.train('no-such-session', PERSON, [wav(3000)])), ['A300']);
  assert.equal(value(await s.voice.train(s.token, PERSON, [wav(3000)])).recordings, 4);
  assert.equal(value(await s.voice.train(s.token, PERSON, [wav(3000), wav(3000)])).recordings, 6);
  assert.deepEqual(codes(await s.voice.train(s.token, PERSON, [wav(3000, 'voice:bo')])), ['V202'], 'someone else is never added');
  assert.deepEqual(codes(await s.voice.train(s.token, PERSON, [])), ['V202']);
  for (let i = 0; i < 3; i += 1) {
    value(s.voice.startChallenge(s.token, PERSON));
    s.said.text = 'nothing';
    await s.voice.check(s.token, PERSON, wav(2000));
  }
  assert.deepEqual(codes(await s.voice.train(s.token, PERSON, [wav(3000)])), ['V302'], 'a pause cannot be trained away');
  s.clock.advance(365 * 86_400_000);
  const again = value(s.accounts.signIn(ada, PERSON, { create: false })).session.token;
  assert.deepEqual(codes(await s.voice.train(again, PERSON, [wav(3000)])), ['V203']);
  const actions = s.auditLog.entries().map((e) => `${e.body.action}:${e.body.stage}`).filter((a) => a.startsWith('voice-train'));
  assert.ok(actions.includes('voice-train:done') && actions.includes('voice-train:refused'));
});

test('VOI-T010 a service can give its own sessions and people: any app\'s people can use the voice check', async () => {
  const store = new MemoryVault();
  const auditLog = new MemoryAuditLog<AuditEvent>();
  const clock = steppingClock(T0, 0);
  const sessions = new Sessions(new Documents(store, auditLog, clock), SETTINGS);
  const people = new Set(['acct-0a1b2c3d4e5f60718293a4b5c6d7e8f9']);
  const accounts = { sessions, has: (id: string) => people.has(id) };
  const said = { text: '' };
  const speech = { ...testSpeechEngine, async transcribe() { return { text: said.text, durationMs: 2000 }; } };
  const engines: VoiceEngines = { speaker: { engine: testSpeakerEngine, ctx: { store: 'service-store' } }, speech: { engine: speech, ctx: {} } };
  const voice = new VoiceFactor({ accounts, store, auditLog, settings: SETTINGS, engines, clock });
  const [person] = [...people];
  const token = value(sessions.create(person ?? '')).token;
  value(await voice.enroll(token, PERSON, clips, 'consent-doc-1'));
  const c = value(voice.startChallenge(token, PERSON));
  said.text = c.spoken;
  assert.equal(value(await voice.check(token, PERSON, wav(2000))).account, person);
  assert.deepEqual(value(await voice.purge(SYSTEM)), { removed: [], failed: [] });
  people.clear();
  assert.deepEqual(value(await voice.purge(SYSTEM)).removed, [person], 'a person the service no longer has is removed');
});

test('VOI-T011 recording check: unset refuses, false turns it off, and only a calibrated score at the threshold passes', () => {
  const codes = (r: Result<unknown>): string[] => (r.ok ? [] : r.issues.map((i) => i.code));
  assert.deepEqual(codes(readSpoofSettings({ voice: VOICE })), ['A100'], 'there is no default: the owner says false or sets the check');
  assert.equal(value(readSpoofSettings({ voice: { ...VOICE, spoof: false } })), null);
  assert.deepEqual(codes(readSpoofSettings({ voice: { ...VOICE, spoof: {} } })), ['A100', 'A100', 'A100']);
  assert.deepEqual(codes(readSpoofSettings({ voice: { ...VOICE, spoof: { model: ' ', aggregation: 'max', threshold: Number.NaN } } })), ['V101', 'V101', 'V101']);
  assert.deepEqual(codes(readSpoofSettings({ voice: { ...VOICE, spoof: true } })), ['V101']);
  const s = value(readSpoofSettings({ voice: { ...VOICE, spoof: { model: 'cm-1', aggregation: 'min', threshold: -1.5 } } }));
  assert.deepEqual(s, { model: 'cm-1', aggregation: 'min', threshold: -1.5 });
  assert.ok(decideSpoof({ modelId: 'cm-1', aggregation: 'min', score: -1.5 }, s).ok, 'a score at the threshold passes');
  assert.deepEqual(codes(decideSpoof({ modelId: 'cm-1', aggregation: 'min', score: -1.6 }, s)), ['V313']);
  assert.deepEqual(codes(decideSpoof({ modelId: 'cm-2', aggregation: 'min', score: 9 }, s)), ['V112'], 'another model is never read as a pass');
  assert.deepEqual(codes(decideSpoof({ modelId: 'cm-1', aggregation: 'mean', score: 9 }, s)), ['V112']);
  assert.equal(voiceMeaning('V313').says, voiceMeaning('V310').says, 'a person cannot tell which part did not pass');
  assert.ok('V112' in VOICE_CODES);
});
