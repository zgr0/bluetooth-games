import { describe, expect, it } from 'vitest';

import { guarded, HOME_TITLES, labelsIn, refusalIn } from '../../scripts/tap-match.mjs';
import { strings } from '../i18n/strings';

describe('npm run tap', () => {
  it('finds the home screen by its title, in both languages', () => {
    expect(HOME_TITLES).toEqual([strings('en').appTitle, strings('tr').appTitle]);
    const xml = `<node text="${strings('tr').appTitle}" content-desc="" bounds="[40,100][680,180]" />`;
    expect(HOME_TITLES.map((t: string) => labelsIn(xml).get(t))).toEqual([undefined, [40, 100, 680, 180]]);
  });

  it('a touch that was sent says nothing, and one that was held back says what is in front', () => {
    expect(refusalIn('')).toBeNull();
    const front = 'topResumedActivity=ActivityRecord{a1b2c3 u0 com.android.settings/.Settings t12}';
    expect(refusalIn(`NOT_IN_FRONT ${front}\n`)).toContain('com.android.settings/.Settings is.');
    expect(refusalIn('NOT_IN_FRONT \n')).toContain('something else is.');
    // The command must use the word that refusalIn looks for.
    expect(guarded('input tap 1 2')).toContain('echo "NOT_IN_FRONT $f"');
  });
});
