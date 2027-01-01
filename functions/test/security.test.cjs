const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { db, authUsers, reset, call, notificationsFor } = require('./fake-firebase.cjs');
const fns = require('../lib/index.js');

const denied = { code: 'permission-denied' };
beforeEach(reset);

test('no callable writes transactions into an account the caller names', () => {
  assert.equal('recordTransactionForUser' in fns, false);
});

describe('shared account membership', () => {
  const ACCOUNT = 'accounts/shared';
  const respond = (accept, uid = 'bob') =>
    call(fns.respondAccountInvite, uid, { accountId: 'shared', accept });
  const seed = (status) => {
    const on = status === 'active';
    db[ACCOUNT] = {
      ownerId: 'owner',
      name: 'Shared',
      members: [
        { memberId: 'bob', memberDisplayName: 'Bob', status, isJoined: on, isActive: on },
      ],
      memberIds: status === 'inactive' ? [] : ['bob'],
      activeMemberIds: on ? ['bob'] : [],
    };
  };

  test('a removed member cannot let themselves back in', async () => {
    seed('active');
    await call(fns.removeAccountMember, 'owner', { accountId: 'shared', memberId: 'bob' });
    await assert.rejects(respond(true), denied);
    assert.deepEqual(db[ACCOUNT].activeMemberIds, []);
    assert.deepEqual(db[ACCOUNT].memberIds, []);
  });

  test('someone who left needs a new invite, and then can join', async () => {
    seed('active');
    await respond(false);
    await assert.rejects(respond(true), denied);
    await call(fns.addAccountMember, 'owner', { accountId: 'shared', memberId: 'bob' });
    await respond(true);
    assert.deepEqual(db[ACCOUNT].activeMemberIds, ['bob']);
  });

  test('an invited member can accept or decline', async () => {
    seed('invited');
    await respond(true);
    assert.deepEqual(db[ACCOUNT].activeMemberIds, ['bob']);
    seed('invited');
    await respond(false);
    assert.deepEqual(db[ACCOUNT].memberIds, []);
  });

  test('accepting twice tells the owner once', async () => {
    seed('invited');
    await respond(true);
    await respond(true);
    assert.deepEqual(notificationsFor('owner'), ['ACCOUNT_INVITE_ACCEPTED']);
  });

  test('a row claiming to be active does not become a member', async () => {
    seed('active');
    db[ACCOUNT].activeMemberIds = [];
    await call(fns.addAccountMember, 'owner', { accountId: 'shared', memberId: 'cara' });
    assert.deepEqual(db[ACCOUNT].activeMemberIds, []);
  });

  test('a stranger cannot join', async () => {
    seed('invited');
    await assert.rejects(respond(true, 'mallory'), denied);
  });
});

describe('invites by email', () => {
  const EMAIL = 'victim@example.com';
  const find = async (email = EMAIL) => (await call(fns.findUserByEmail, 'owner', { email })).user;
  const invite = () =>
    call(fns.sendGroupInvite, 'owner', { groupId: 'g', inviteeEmail: EMAIL });

  beforeEach(() => {
    db['groups/g'] = { creatorId: 'owner', name: 'Trip', members: [] };
    // The attack: another user wrote the victim's address on their own profile.
    db['users/mallory'] = { displayName: 'Mallory', email: EMAIL };
    authUsers.push({ uid: 'mallory', email: 'mallory@example.com', emailVerified: true });
  });

  test('go to the verified owner, not to a profile claiming the address', async () => {
    db['users/victim'] = { displayName: 'Victim' };
    authUsers.push({ uid: 'victim', email: EMAIL, emailVerified: true });
    assert.equal((await find(' Victim@Example.com ')).uid, 'victim');
    await invite();
    assert.deepEqual(db['groups/g'].memberIds, ['victim']);
    assert.deepEqual(notificationsFor('mallory'), []);
  });

  test('find nobody when only a profile claims the address', async () => {
    assert.equal(await find(), null);
    await assert.rejects(invite(), { code: 'not-found' });
  });

  test('ignore an unverified sign-up unless an admin exempted it', async () => {
    db['users/new'] = { displayName: 'New' };
    authUsers.push({ uid: 'new', email: EMAIL, emailVerified: false });
    assert.equal(await find(), null);
    db['users/new'].skipEmailVerification = true;
    assert.equal((await find()).uid, 'new');
  });

  test('need a signed-in caller', async () => {
    await assert.rejects(call(fns.findUserByEmail, null, { email: EMAIL }), {
      code: 'unauthenticated',
    });
  });
});

test('the public directory drops old email hashes', async () => {
  db['user-directory/u'] = { uid: 'u', displayName: 'U', photoURL: null, emailHash: 'abc' };
  const after = { data: () => ({ displayName: 'U', email: 'u@example.com' }) };
  await fns.onUserProfileWrite.run({ params: { uid: 'u' }, data: { after } });
  assert.deepEqual(Object.keys(db['user-directory/u']).sort(), [
    'displayName',
    'photoURL',
    'uid',
    'updatedAt',
  ]);
});
