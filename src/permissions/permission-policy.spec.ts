import {
  DEFAULT_PERMISSION_NAMES,
  withDefaultPermissions,
} from './permission-policy';

describe('withDefaultPermissions', () => {
  it('salo:update is a default permission for every POS account', () => {
    expect(DEFAULT_PERMISSION_NAMES).toContain('salo:update');
    expect(withDefaultPermissions([])).toEqual(['salo:update']);
  });

  it('keeps existing permissions without duplicates', () => {
    expect(
      withDefaultPermissions(['orders:view', 'salo:update']).sort(),
    ).toEqual(['orders:view', 'salo:update']);
  });

  it('skips a default permission that is denied', () => {
    expect(
      withDefaultPermissions(['orders:view'], (p) => p === 'salo:update'),
    ).toEqual(['orders:view']);
  });
});
