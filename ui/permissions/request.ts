import { PermissionsAndroid, type Permission } from 'react-native';

import type { Answer } from './plan';

/** Whether every one is granted already, so that no dialog is needed. */
export async function checkPermissions(permissions: readonly string[]): Promise<boolean> {
  try {
    const granted = await Promise.all(permissions.map((p) => PermissionsAndroid.check(p as Permission)));
    return granted.every(Boolean);
  } catch {
    return false;
  }
}

/** Shows the system dialogs. One answer per permission, in the same order. */
export async function requestPermissions(permissions: readonly string[]): Promise<readonly Answer[]> {
  if (permissions.length === 0) return [];
  try {
    const result = await PermissionsAndroid.requestMultiple(permissions as Permission[]);
    return permissions.map((p) => result[p as Permission] ?? 'denied');
  } catch {
    return permissions.map(() => 'denied');
  }
}
