import { describe, expect, it } from 'vitest';

import { permissionsFor, primerStep, type Need } from '../permissions/plan';

const SCAN = 'android.permission.BLUETOOTH_SCAN';
const ADVERTISE = 'android.permission.BLUETOOTH_ADVERTISE';
const CONNECT = 'android.permission.BLUETOOTH_CONNECT';
const CAMERA = 'android.permission.CAMERA';

const NEEDS: readonly Need[] = ['host', 'join', 'camera'];

describe('permissionsFor', () => {
  it.each([31, 34, 36])('asks for the nearby devices permissions on API %i', (api) => {
    expect(permissionsFor('host', api)).toEqual({ supported: true, permissions: [ADVERTISE, CONNECT] });
    expect(permissionsFor('join', api)).toEqual({ supported: true, permissions: [SCAN, CONNECT] });
  });

  // Scanning there needs location, which the app never asks for.
  it.each([24, 29, 30])('lets API %i host without asking, but not join', (api) => {
    expect(permissionsFor('host', api)).toEqual({ supported: true, permissions: [] });
    expect(permissionsFor('join', api)).toEqual({ supported: false, permissions: [] });
  });

  it.each([24, 30, 31, 36])('asks for the camera on API %i', (api) => {
    expect(permissionsFor('camera', api)).toEqual({ supported: true, permissions: [CAMERA] });
  });

  it('never asks for location', () => {
    for (let api = 24; api <= 40; api++) {
      for (const need of NEEDS) {
        for (const p of permissionsFor(need, api).permissions) expect(p).not.toContain('LOCATION');
      }
    }
  });
});

describe('primerStep', () => {
  it('explains before the first dialog', () => {
    expect(primerStep(false, null)).toBe('explain');
  });

  it('goes on when everything was granted before', () => {
    expect(primerStep(true, null)).toBe('go');
    // The player may have allowed it in Settings after refusing.
    expect(primerStep(true, ['never_ask_again'])).toBe('go');
  });

  it('goes on when every answer is yes, or nothing was needed', () => {
    expect(primerStep(false, ['granted', 'granted'])).toBe('go');
    expect(primerStep(false, [])).toBe('go');
  });

  it('can ask again after a plain no', () => {
    expect(primerStep(false, ['denied'])).toBe('denied');
    expect(primerStep(false, ['granted', 'denied'])).toBe('denied');
  });

  it('sends the player to Settings after a permanent no, whatever else was answered', () => {
    expect(primerStep(false, ['never_ask_again'])).toBe('open_settings');
    expect(primerStep(false, ['denied', 'never_ask_again'])).toBe('open_settings');
    expect(primerStep(false, ['never_ask_again', 'denied'])).toBe('open_settings');
  });
});
