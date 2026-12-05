// Copyright (c) 2026 G-ynthetic Labs LLC. All rights reserved.
// Proprietary and confidential. Trade secret of G-ynthetic Labs LLC. Unauthorized copying, use or disclosure is prohibited. See LICENSE.
/**
 * Voice sign-in: voice as a second factor for an account on this computer. Enrollment with consent and a retention
 * date, a fresh spoken challenge per check, the owner's thresholds, a pause after too many checks that do not pass,
 * and an audit log of every attempt. The engines that score come from adapter-lib.
 *
 * Spec: docs/design.md § Voice sign-in
 * Source of truth: the parts it re-exports
 * @feature accounts-voice
 */
export * from './setup/index.ts';
export * from './enroll/index.ts';
export * from './verify/index.ts';
