import { describe, expect, it } from 'vitest';
import {
  buildBackupJson,
  buildRestoredData,
  categoryConflicts,
  defaultData,
  readRestoreBackup,
} from '../../src/application/index';
import {
  activeStrategies,
  defaultCategories,
  defaultValueTiers,
  STRATEGY_FULL,
} from '../../src/modules/classification/index';
import { cycle } from '../fixtures';

const enabled = (id: string) => ({
  id,
  name: id,
  archived: false,
  strategy: '先休息',
  strategyActive: true,
});

describe('BL-24 合成备份与恢复', () => {
  it.each([
    ['纯周期数组', [cycle()]],
    ['schema 1', { schemaVersion: 1, cycles: [cycle()] }],
    ['schema 2', { schemaVersion: 2, cycles: [cycle()] }],
    [
      'schema 3',
      { schemaVersion: 3, settings: { categories: defaultCategories() }, cycles: [cycle()] },
    ],
  ] as const)('%s 无备注和策略仍可恢复，不自动启用', (_, input) => {
    const backup = readRestoreBackup(input);
    const restored = buildRestoredData(defaultData(), backup, 'overwrite');
    expect(restored.schemaVersion).toBe(3);
    expect(restored.cycles[0].session?.segments[0]).toMatchObject({
      category: 'work',
      note: '原备注',
    });
    expect(restored.settings.categories).toEqual(defaultCategories());
    expect(activeStrategies(restored.settings.categories)).toEqual([]);
  });

  it('系统分类策略按冲突选择恢复，重名 ID 档位合并保留本机备注、覆盖采用备份备注', () => {
    const data = defaultData();
    const sleep = data.settings.categories.find((item) => item.id === 'sleep')!;
    Object.assign(sleep, { note: '休息', strategy: '先设闹钟', strategyActive: true });
    data.settings.valueTiers = defaultValueTiers();
    data.settings.valueTiers[0].note = '专注';
    const backup = readRestoreBackup(JSON.parse(buildBackupJson([cycle()], data.settings)));
    expect(backup.valueTiers?.[0].note).toBe('专注');
    const current = defaultData();
    current.settings.valueTiers![0].note = '本机';
    expect(
      categoryConflicts(current.settings.categories, backup.categories).map((item) => item.id),
    ).toEqual(['sleep']);
    expect(() => buildRestoredData(current, backup, 'merge')).toThrow('请先确认');
    const local = buildRestoredData(current, backup, 'merge', { sleep: 'local' });
    expect(activeStrategies(local.settings.categories)).toEqual([]);
    const incoming = buildRestoredData(current, backup, 'merge', { sleep: 'backup' });
    expect(activeStrategies(incoming.settings.categories)).toEqual([sleep]);
    expect(incoming.settings.valueTiers?.[0].note).toBe('本机');
    const overwritten = buildRestoredData(current, backup, 'overwrite', { sleep: 'backup' });
    expect(overwritten.settings.valueTiers?.[0].note).toBe('专注');
  });

  it.each([{ note: '新说明' }, { strategy: '新策略' }, { strategyActive: false }])(
    '仅 %o 改变也触发冲突，缺失和显式停用等价',
    (patch) => {
      const local = enabled('study');
      expect(categoryConflicts([local], [{ ...local, ...patch }])).toHaveLength(1);
      expect(
        categoryConflicts(
          [{ ...local, strategyActive: false }],
          [{ ...local, strategyActive: undefined }],
        ),
      ).toEqual([]);
    },
  );

  it('异常备份按码点截断，只启用前三条有效策略，空白和归档不占名额', () => {
    const data = defaultData();
    data.settings.categories.push(
      { ...enabled('archived'), archived: true },
      { ...enabled('blank'), strategy: '  ' },
      { ...enabled('first'), note: '🌙'.repeat(121), strategy: '读'.repeat(81) },
      enabled('second'),
      enabled('third'),
      enabled('fourth'),
    );
    data.settings.valueTiers = [{ ...defaultValueTiers()[0], note: '🌙'.repeat(121) }];
    const backup = readRestoreBackup(data);
    const active = activeStrategies(backup.categories);
    expect(active.map((item) => item.id)).toEqual(['first', 'second', 'third']);
    expect(active[0]).toMatchObject({ note: '🌙'.repeat(120), strategy: '读'.repeat(80) });
    expect(backup.valueTiers?.[0].note).toBe('🌙'.repeat(120));
    for (const id of ['archived', 'blank', 'fourth']) {
      expect(backup.categories.find((item) => item.id === id)?.strategyActive).toBe(false);
    }
  });

  it('两份各自合法的目录合并后超过三条，拒绝恢复并保留原数据', () => {
    const current = defaultData();
    current.settings.categories.push(enabled('one'), enabled('two'));
    const incoming = defaultData();
    incoming.settings.categories.push(enabled('three'), enabled('four'));
    const before = structuredClone(current);
    expect(() => buildRestoredData(current, readRestoreBackup(incoming), 'merge')).toThrow(
      STRATEGY_FULL,
    );
    expect(current).toEqual(before);
  });
});
