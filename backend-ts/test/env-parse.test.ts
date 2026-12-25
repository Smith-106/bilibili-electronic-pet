import { describe, expect, it } from 'vitest';

import {
  MAX_INTERVAL_SECONDS,
  MAX_TIMEOUT_MS,
  parseEnvBoolean,
  parseEnvFloat,
  parseEnvInt,
  parseOptionalEnvInt,
} from '../src/lib/env-parse.js';

describe('env-parse bounded helpers (ISS-011)', () => {
  describe('parseEnvInt', () => {
    it('returns parsed integer within inclusive bounds', () => {
      expect(parseEnvInt('1', 10, 1, 100)).toBe(1);
      expect(parseEnvInt('42', 10, 1, 100)).toBe(42);
      expect(parseEnvInt('100', 10, 1, 100)).toBe(100);
    });

    it('falls back on undefined, blank, non-numeric, or out-of-range values', () => {
      expect(parseEnvInt(undefined, 10, 1, 100)).toBe(10);
      expect(parseEnvInt('   ', 10, 1, 100)).toBe(10);
      expect(parseEnvInt('abc', 10, 1, 100)).toBe(10);
      expect(parseEnvInt('0', 10, 1, 100)).toBe(10);
      expect(parseEnvInt('-5', 10, 1, 100)).toBe(10);
      expect(parseEnvInt('101', 10, 1, 100)).toBe(10);
    });

    it('supports clamp-max overflow strategy while still falling back below min', () => {
      expect(parseEnvInt('5000', 20, 1, 1000, { overflow: 'clamp-max' })).toBe(1000);
      expect(parseEnvInt('0', 20, 1, 1000, { overflow: 'clamp-max' })).toBe(20);
      expect(parseEnvInt('nan', 20, 1, 1000, { overflow: 'clamp-max' })).toBe(20);
    });
  });

  describe('parseEnvFloat', () => {
    it('returns parsed float within bounds and handles exclusive bounds', () => {
      expect(parseEnvFloat('0.7', 0.5, 0, 1)).toBe(0.7);
      expect(parseEnvFloat('0', 0.5, 0, 1)).toBe(0);
      expect(parseEnvFloat('0', 0.1, 0, 1, { exclusiveMin: true })).toBe(0.1);
      expect(parseEnvFloat('1', 0.1, 0, 1, { exclusiveMin: true })).toBe(1);
      expect(parseEnvFloat('1', 0.1, 0, 1, { exclusiveMax: true })).toBe(0.1);
    });

    it('falls back on invalid/non-finite floats and supports clamp-max', () => {
      expect(parseEnvFloat(undefined, 0.5, 0, 1)).toBe(0.5);
      expect(parseEnvFloat('', 0.5, 0, 1)).toBe(0.5);
      expect(parseEnvFloat('NaN', 0.5, 0, 1)).toBe(0.5);
      expect(parseEnvFloat('Infinity', 0.5, 0, 1)).toBe(0.5);
      expect(parseEnvFloat('-0.1', 0.5, 0, 1)).toBe(0.5);
      expect(parseEnvFloat('2.5', 0, 0, 1, { overflow: 'clamp-max' })).toBe(1);
    });
  });

  describe('parseOptionalEnvInt', () => {
    it('returns undefined for missing or out-of-range values and integer when valid', () => {
      expect(parseOptionalEnvInt(undefined, 1, 128)).toBeUndefined();
      expect(parseOptionalEnvInt('', 1, 128)).toBeUndefined();
      expect(parseOptionalEnvInt('abc', 1, 128)).toBeUndefined();
      expect(parseOptionalEnvInt('0', 1, 128)).toBeUndefined();
      expect(parseOptionalEnvInt('129', 1, 128)).toBeUndefined();
      expect(parseOptionalEnvInt('16', 1, 128)).toBe(16);
    });
  });

  describe('parseEnvBoolean & timer bounds (W1-02)', () => {
    it('parses canonical true/false tokens case-insensitively and falls back on unknown values', () => {
      expect(parseEnvBoolean(undefined, true)).toBe(true);
      expect(parseEnvBoolean('   ', false)).toBe(false);
      expect(parseEnvBoolean('true', false)).toBe(true);
      expect(parseEnvBoolean('1', false)).toBe(true);
      expect(parseEnvBoolean(' YES ', false)).toBe(true);
      expect(parseEnvBoolean('On', false)).toBe(true);
      expect(parseEnvBoolean('false', true)).toBe(false);
      expect(parseEnvBoolean('0', true)).toBe(false);
      expect(parseEnvBoolean('no', true)).toBe(false);
      expect(parseEnvBoolean('OFF', true)).toBe(false);
      expect(parseEnvBoolean('maybe', true)).toBe(true);
      expect(parseEnvBoolean('maybe', false)).toBe(false);
    });

    it('keeps MAX_INTERVAL_SECONDS * 1000 within 32-bit signed timeout limit', () => {
      expect(MAX_TIMEOUT_MS).toBe(2_147_483_647);
      expect(MAX_INTERVAL_SECONDS * 1000).toBeLessThanOrEqual(MAX_TIMEOUT_MS);
      expect(parseEnvInt('999999999', 300, 1, MAX_INTERVAL_SECONDS, { overflow: 'clamp-max' })).toBe(
        MAX_INTERVAL_SECONDS,
      );
    });
  });
});
