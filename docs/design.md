<!-- Copyright (c) 2026 G-ynthetic Labs LLC. All rights reserved. -->
<!-- Proprietary and confidential. Trade secret of G-ynthetic Labs LLC. Unauthorized copying, use or disclosure is prohibited. See LICENSE. -->
# Accounts-core · design note

**G-ynthetic Labs · Internal · SIMULATED until the owner's word** · 21 Nov 2026

Accounts-core is the user accounts module every G-ynthetic Labs product pins. It covers:

- user accounts kept on the person's own computer;
- the ways to sign in;
- sessions;
- the telemetry runtime;
- voice as an extra check for a signed-in person.

Poly (Agent-Advocate-core and its editions) is the first product to use it.

## What lives where

The repo map is POL-REPO-001.

| Concern | Home |
|---|---|
| Accounts, sessions, passwords, magic links, what is kept on the computer, the telemetry runtime (consent, counting, export) | **Accounts-core** (this repository) |
| Sign in with Google, Apple, GitHub: proving who the person is and handing over a checked identity | **connectors-lib**: `sign-in-google`, `sign-in-apple`, `sign-in-github`, built on its sign-in kit |
| The telemetry probe contract and the per-use-case probes | **adapter-lib**: `telemetry/`, plus `domains/<product>/` for one product's probes |
| Sealing secrets at rest | **The product's vault**, such as Poly's `@poly/vault`. Accounts-core seals nothing itself. |

Accounts-core holds no adapters and no connectors. A product wires them together:

1. A connector proves who the person is.
2. Accounts-core keeps the account.
3. A probe counts what the person agreed to.

## Accounts (`@accounts/core`)

### Storage: the product's vault

- Every account, session, consent and count is one JSON document.
- Each document is sealed by the product's vault through the `Vault` port: `put`, `get`, `remove`, `names`.
- `get` returns a `SecretValue` with `use` and `wipe`. This is the same shape as Poly's vault.
- `vaultProblems(vault)` is a conformance check. A product runs it against its own vault.
- Item names are lower-case kebab-case, at most 64 characters, so they round-trip through Poly's vault.

### Audit log

- Every change is first written to the product's audit log as `asked`, then as `done` or `refused` with its codes.
- If the audit log will not take the `asked` entry, nothing changes (A402).
- The audit log holds:
  - the action;
  - the account id;
  - the stage;
  - the codes;
  - the time.
- It never holds an address, a provider's `sub`, a token or a password.
- The audit log is tamper-evident through the product's hash chain. It is never called tamper-proof.

### Identities

- A sign-in arrives as `{ provider, sub, email?, email_verified }`, using the OpenID Connect claim names.
- The provider's `sub` is never stored as it came. It is kept as a keyed hash (HMAC-SHA256) under a pepper sealed in the vault.
- Emails are kept masked, except for an email account's own address.
- One account can link several sign-ins.
- The last sign-in on an account cannot be unlinked (A204).
- A verified magic link reaching an account whose email was unverified marks that sign-in verified and clears the password.

### Sessions

- A session token is 32 random bytes.
- The vault keeps only its SHA-256 digest.
- `create`, `validate`, `revoke` and `revokeAll` manage sessions.
- How long a session lasts is the owner's `sessionMinutes`.

### Passwords

- Only a scrypt password hash is kept, in the form `scrypt$N$r$p$salt$hash` (RFC 7914).
- Lockout follows the owner's `lockoutThreshold` and `lockoutMinutes`.
- Every scrypt number and the minimum length are the owner's.

### Who may change things

- Only a person creates, renames, links, unlinks or removes an account, sets a password, or signs out (D-145, D-208).
- An assistant is refused (A110).

## Email ways in (`@accounts/email`)

- **Email and password.** Two functions handle it:
  - `createUserWithEmailAndPassword` makes the account. The email is not verified this way, and the account says so.
  - `signInWithEmailAndPassword` signs in to it.
- **Magic links**, which are optional and off until the owner turns them on:
  - The token is 32 bytes. Only its digest is kept.
  - A link works once and is removed before anything is returned.
  - The token travels in the link's fragment.
  - The link opens only at the owner's `linkBase`: a private-use scheme, loopback with a port, or https.
  - Sending goes through a `MailSender` port. `SimulatedOutbox` stands in until the owner chooses the service.
  - A rate limiter caps how many links one address may be sent (the owner's `maxSends` per `windowMinutes`).
  - If sending fails, the link is revoked and the rate limit released.
  - The answer never says whether an account exists.

## Telemetry (`@accounts/telemetry`)

### Probes

- Probes come from adapter-lib and are checked against its contract before they run.
- A probe declares counters, each with a description and at most one attribute of fixed values. This follows OpenTelemetry's counter and attribute in name only.
- A probe also declares a disclosure: what it collects, why, and what it never collects.

### Consent

- Consent is per person and per probe.
- It is off by default and given for one probe version, so a new version is asked for again.
- Saying no deletes what that probe counted for the person.
- Only a person gives or withdraws consent.

### Counting

- The meter hands each local event to the probes the person agreed to.
- It keeps only what the contract accepts, by export interval (the owner's `exportIntervalDays`).
- Nothing is counted while telemetry is off (T110).

### Export

- A person sees exactly what would be sent (`preview`) and sends it (`export`). An assistant cannot.
- Batches hold only ended intervals and are added up across everyone on the computer who agreed.
- Every series below the owner's `suppressionThreshold` is left out, and only how many were left out is said.
- Batches hold no account, person or time beyond the interval's days.
- A batch with every series suppressed is dropped and never sent.
- If the exporter fails, nothing is lost (T200).
- Every batch sent is kept in the history.

## Voice sign-in (`@accounts/voice`)

### What it is, and what it is not

- **An extra check, never a way in on its own.** Every call needs an open session from another way in. A check
  that passes opens nothing; it says the voice matched, and the product decides what that unlocks.
- **Not a NIST authenticator.** NIST SP 800-63B-4 § 3.2.3.2 says biometric comparison based on voice shall not be used.
  So this check never counts towards an authentication assurance level. Decided 5 Dec 2026: voice sign-in is offered
  in private, non-government apps only. It is not offered in government or agency deployments that follow NIST 800-63.
- **Where the parts live.**
  - adapter-lib scores: its speaker engine and speech engine, and its voice liveness evidence.
  - Accounts-core decides.
  - Voice-Analyzer is the voice program on the person's computer.

### Enrollment

- Only a person with an open session enrolls.
- The person records a few WAV clips.
- A reference to the signed consent is required (V204). The consent purpose is the owner's `consentPurpose`.
- The consent ends `retentionDays` after enrollment. This is the published retention date.
- The voiceprint stays in the speaker engine's own encrypted store, under an id of `vp-` and 32 random hex characters.
  The id says nothing about the account.
- The account keeps a `voice-…` record linking the account, the voiceprint id, the consent and the count of checks
  that did not pass.
- If the record cannot be written, the new voiceprint is deleted again.

### Training

- The person adds recordings whenever they like (`train`), so the voiceprint learns how they sound on other days,
  microphones and rooms. Only a person with an open session trains.
- The speaker engine checks each recording against the enrolled voice with the owner's `threshold` and refuses one
  that does not match (V202), so a recording of someone else is never added.
- Training is refused while voice checks are paused (V302), so a pause cannot be trained away, and once consent has
  ended (V203).
- The record does not change: the voiceprint lives in the engine, and the record only points at it.

### A service for other products' people

`VoiceFactor` takes `accounts`: anything with `sessions.validate(token)` and `has(account)`. Accounts-core's
`Accounts` fits as it is. A service that checks voices for another product's people gives Accounts-core's own
`Sessions` for its tokens and its own list of people for `has`, so the same rules (consent, retention, challenges,
the owner's numbers, the pause, the audit log) hold for them. `purge` removes the voice of anyone `has` no longer
knows.

### Challenges

- Before each check the person is shown a fresh random digit string to read aloud: `challengeDigits` digits from a
  cryptographic source.
- A challenge lasts `challengeSeconds` and works once.
- A new challenge replaces the waiting one.
- A recording made before the challenge was shown cannot answer it.
- A live voice clone or real-time voice conversion can answer it. The recording check below is the part that looks
  for synthetic speech.

### The decision

The same clip goes to the speaker engine and the speech engine. A check passes only when all three hold:

- the clip is at least `minSpeechMs` long (V312);
- the speaker score is at least the owner's calibrated `threshold` (V310);
- the digits heard are at most `maxDigitErrors` edits from the challenge (V311).

After the check:

- A person is told only that the check did not pass, because V310, V311 and V312 say the same words. The audit log
  keeps the exact code.
- `lockoutThreshold` checks that do not pass pause voice checks for `lockoutMinutes` (V302).
- An engine that fails (V111) is not counted against the person.

### The recording check

A spoof engine from adapter-lib scores a recording for synthetic, cloned or converted speech. The score is a bona fide
log-odds: higher means more likely a live human voice. `readSpoofSettings` reads the owner's `voice.spoof`:

- `false` turns the check off, on the owner's word. Leaving it unset refuses (A100).
- Otherwise `model` (the countermeasure model id), `aggregation` (`min`, `mean` or `single`) and `threshold` are all
  required (V101 when one is wrong). There is no default threshold: the right one differs by microphone and channel,
  so the owner calibrates it on the deployment's own recordings for that model and aggregation.

`decideSpoof` passes a score at or above the threshold:

- A score below it is V313, which says the same words to the person as V310 to V312.
- A score from another model or aggregation cannot be compared with the threshold, so it is refused as V112 and never
  read as a pass.

The product that holds the recordings runs the check before a recording is enrolled, trained on or checked.
Whether a recording check that does not pass counts towards the pause is the owner's to decide; today it does not.

### Where audio goes

- Both engines must run on this computer unless the owner sets `allowOnlineEngines` to true. The check happens
  before any audio is sent (V110).
- The Voice-Analyzer engine runs offline, and its store key reaches it only through its environment.

### Removal and retention

- `forget` deletes the voiceprint first, then the record and any waiting challenge.
- `purge` removes every voice whose consent has ended or whose account is gone. The product runs it on a schedule,
  as the system.
- Removing an account does not call the voice factor. The next purge removes that account's voice.

### The audit log

- Every enrollment, training, challenge, check, removal and purge is recorded with its codes.
- Scores, transcripts, challenge digits and voiceprint ids are never recorded or returned.

## Numbers

Every number is the owner's, and an unset number refuses (A100 and A101):

- session length;
- the scrypt numbers, minimum length and lockout;
- link life, sends and window;
- export interval and suppression threshold;
- voice: threshold, challenge digits and seconds, digit errors allowed, shortest clip, lockout, retention days, the
  consent purpose, and whether online engines are allowed.

None is invented here. The tests use made-up values only.

## Checks

`npm run check` runs:

- the type check;
- the code map, which covers 1×3×n modules, line limits and features;
- the legal notice;
- the test keys;
- the internal-words check;
- every test.

The test keys are ACC-T, EML-T, TEL-T and VOI-T. The tests run against a simulated vault, audit log, outbox and exporter, with synthetic `.test` people only.
