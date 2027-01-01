import { activeMemberCount } from './group-balance.utils';

describe('activeMemberCount', () => {
  const member = (memberId: string, isActive = true) => ({ memberId, isActive }) as never;
  it('counts the creator once and leaves out pending invites', () => {
    expect(activeMemberCount({ creatorId: 'a', members: [member('a')] })).toBe(1);
    expect(activeMemberCount({ creatorId: 'a', members: [member('a'), member('b'), member('c', false)] })).toBe(2);
    expect(activeMemberCount({ creatorId: 'a', members: [] })).toBe(1);
  });
});
