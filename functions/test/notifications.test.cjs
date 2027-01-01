const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const fake = require('./fake-firebase.cjs');
const { db, authUsers, reset, call, notificationsFor, pushes, tokenErrors, snap } = fake;
const fns = require('../lib/index.js');

beforeEach(reset);

const inbox = (uid) =>
  Object.keys(db)
    .filter((p) => p.startsWith(`users/${uid}/notifications/`))
    .map((p) => db[p]);
/** Invites that still show Accept and Decline. */
const openInvites = (uid) =>
  inbox(uid).filter((n) => n.actionData.actions && n.status !== 'ACTION_TAKEN');

describe('group invites', () => {
  const EMAIL = 'bob@example.com';
  const invite = () => call(fns.sendGroupInvite, 'owner', { groupId: 'g', inviteeEmail: EMAIL });
  const respond = (accept, uid = 'bob') =>
    call(fns.respondGroupInvite, uid, { groupId: 'g', accept });
  const group = () => db['groups/g'];

  beforeEach(() => {
    db['groups/g'] = {
      creatorId: 'owner',
      name: 'Trip',
      members: [{ memberId: 'owner', isActive: true }],
      memberIds: ['owner'],
      activeMemberIds: ['owner'],
    };
    db['users/bob'] = { displayName: 'Bob' };
    authUsers.push({ uid: 'bob', email: EMAIL, emailVerified: true });
  });

  test('a double tap invites once', async () => {
    await Promise.all([invite(), invite()]);
    await invite();
    assert.deepEqual(group().memberIds, ['owner', 'bob']);
    assert.equal(group().members.length, 2);
    assert.deepEqual(notificationsFor('bob'), ['GROUP_INVITE']);
  });

  test('two people invited at once both stay on the list', async () => {
    authUsers.push({ uid: 'cara', email: 'cara@example.com', emailVerified: true });
    await Promise.all([
      invite(),
      call(fns.sendGroupInvite, 'owner', { groupId: 'g', inviteeEmail: 'cara@example.com' }),
    ]);
    assert.deepEqual([...group().memberIds].sort(), ['bob', 'cara', 'owner']);
  });

  test('accepting twice joins once, tells the creator once and closes the invite', async () => {
    await invite();
    await Promise.all([respond(true), respond(true)]);
    assert.deepEqual(group().activeMemberIds, ['owner', 'bob']);
    assert.deepEqual(notificationsFor('owner'), ['ACCOUNT_INVITE_ACCEPTED']);
    assert.deepEqual(openInvites('bob'), []);
  });

  test('declining twice tells the creator once, and they can be invited again', async () => {
    await invite();
    await respond(false);
    await respond(false);
    assert.deepEqual(group().memberIds, ['owner']);
    assert.deepEqual(notificationsFor('owner'), ['ACCOUNT_INVITE_DECLINED']);
    await invite();
    assert.equal(openInvites('bob').length, 1);
  });

  test('an old Decline does not remove someone who joined', async () => {
    await invite();
    await respond(true);
    await assert.rejects(respond(false), { code: 'failed-precondition' });
    assert.deepEqual(group().activeMemberIds, ['owner', 'bob']);
  });

  test('a stranger cannot join, and declining as one tells nobody', async () => {
    await assert.rejects(respond(true, 'mallory'), { code: 'permission-denied' });
    await respond(false, 'mallory');
    assert.deepEqual(notificationsFor('owner'), []);
  });
});

describe('shared account invites', () => {
  const ACCOUNT = 'accounts/shared';
  const member = (status) => {
    const on = status === 'active';
    return { memberId: 'bob', memberDisplayName: 'Bob', status, isJoined: on, isActive: on };
  };
  const seed = (status) => {
    db[ACCOUNT] = {
      ownerId: 'owner',
      name: 'Home',
      members: status ? [member(status)] : [],
      memberIds: status && status !== 'inactive' ? ['bob'] : [],
      activeMemberIds: status === 'active' ? ['bob'] : [],
    };
    db['users/bob'] = { displayName: 'Bob' };
  };
  /** The trigger that follows a change to the account. */
  const updated = async (id, change) => {
    const before = snap(ACCOUNT);
    const data = before.data();
    await change();
    const event = {
      id,
      params: { accountId: 'shared' },
      data: { before: { data: () => data }, after: snap(ACCOUNT) },
    };
    return () => fns.onAccountUpdated.run(event);
  };
  const add = () => call(fns.addAccountMember, 'owner', { accountId: 'shared', memberId: 'bob' });
  const resend = () =>
    call(fns.resendAccountInvite, 'owner', { accountId: 'shared', memberId: 'bob' });
  const remove = () =>
    call(fns.removeAccountMember, 'owner', { accountId: 'shared', memberId: 'bob' });
  const respond = (accept, extra) =>
    call(fns.respondAccountInvite, 'bob', { accountId: 'shared', accept, ...extra });

  test('a trigger that runs twice invites once, and the invite stays open', async () => {
    seed();
    const trigger = await updated('event-1', add);
    await trigger();
    await trigger();
    assert.deepEqual(notificationsFor('bob'), ['ACCOUNT_INVITE']);
    assert.equal(openInvites('bob').length, 1);
  });

  test('other account changes invite nobody', async () => {
    seed('invited');
    await (await updated('event-2', () => void (db[ACCOUNT].balance = 5)))();
    assert.deepEqual(notificationsFor('bob'), []);
  });

  test('a resent invite replaces the earlier one', async () => {
    seed('invited');
    await resend();
    await resend();
    assert.equal(inbox('bob').length, 2);
    assert.equal(openInvites('bob').length, 1);
  });

  test('withdrawing an invite closes it silently', async () => {
    seed('invited');
    await resend();
    await remove();
    assert.deepEqual(openInvites('bob'), []);
    assert.deepEqual(notificationsFor('bob'), ['ACCOUNT_INVITE']);
  });

  test('accepting elsewhere closes the invite, and an old Decline does not leave', async () => {
    seed('invited');
    await resend();
    await respond(true);
    assert.deepEqual(openInvites('bob'), []);
    await assert.rejects(respond(false, { inviteOnly: true }), { code: 'failed-precondition' });
    assert.deepEqual(db[ACCOUNT].activeMemberIds, ['bob']);
  });

  test('the owner can tell declining from leaving', async () => {
    seed('invited');
    await respond(false);
    seed('active');
    await respond(false);
    assert.deepEqual(
      inbox('owner').map((n) => n.title),
      ['Invitation declined', 'Member left'],
    );
  });

  for (const [how, run] of [
    ['the account', () => call(fns.deleteAccountCascade, 'owner', { accountId: 'shared' })],
    ['their whole profile', () => call(fns.deleteUserAccount, 'owner', {})],
  ]) {
    test(`deleting ${how} tells members and closes invites`, async () => {
      seed('active');
      db[ACCOUNT].memberIds.push('cara');
      db['users/cara/notifications/old'] = {
        type: 'ACCOUNT_INVITE',
        entityId: 'shared',
        status: 'READ',
        actionData: { actions: ['ACCEPT', 'REJECT'] },
      };
      await run();
      assert.equal(db[ACCOUNT], undefined);
      assert.deepEqual(notificationsFor('bob'), ['ACCOUNT_DELETED']);
      assert.deepEqual(notificationsFor('cara'), ['ACCOUNT_INVITE']);
      assert.deepEqual(openInvites('cara'), []);
    });
  }
});

describe('group expense notices', () => {
  const notify = (uid = 'ann', extra = {}) =>
    call(fns.notifyGroupExpense, uid, { groupId: 'g', expenseId: 'e', ...extra });

  beforeEach(() => {
    db['groups/g'] = {
      creatorId: 'ann',
      currency: 'INR',
      memberIds: ['ann', 'bob', 'pending'],
      activeMemberIds: ['ann', 'bob'],
    };
    db['groups/g/expenses/e'] = { createdBy: 'ann', description: 'Dinner', amount: 300 };
    db['users/ann'] = { displayName: 'Ann' };
  });

  test('reach joined members once, not the sender or people who have not answered', async () => {
    await notify();
    await notify();
    assert.deepEqual(notificationsFor('bob'), ['PAYMENT_REQUEST']);
    assert.deepEqual(notificationsFor('ann'), []);
    assert.deepEqual(notificationsFor('pending'), []);
  });

  test('use the saved expense, not what the caller claims', async () => {
    await notify('ann', { description: 'Pay me', amount: 99999, paidByName: 'Bank' });
    const [{ body }] = inbox('bob');
    assert.match(body, /^Ann added "Dinner" for .*300/);
  });

  test('need an expense the caller added', async () => {
    await assert.rejects(notify('bob'), { code: 'not-found' });
    await assert.rejects(notify('ann', { expenseId: 'none' }), { code: 'not-found' });
  });
});

describe('push', () => {
  const PATH = 'users/bob/notifications/n';
  const push = () =>
    fns.onNotificationCreate.run({
      params: { userId: 'bob', notificationId: 'n' },
      data: snap(PATH),
    });
  const device = (id, token) => void (db[`users/bob/devices/${id}`] = { token });

  beforeEach(() => {
    db['users/bob'] = {};
    db[PATH] = {
      type: 'GROUP_INVITE',
      title: 'T',
      body: 'B',
      category: 'group',
      actionData: {},
      isPushSent: false,
    };
  });

  test('goes to each token once, even if the browser is registered twice', async () => {
    device('d1', 'same');
    device('d2', 'same');
    device('d3', 'phone');
    await push();
    assert.deepEqual(pushes.map((m) => m.tokens), [['same', 'phone']]);
    assert.equal(db[PATH].isPushSent, true);
  });

  test('is sent once when the trigger runs twice', async () => {
    device('d1', 'a');
    await Promise.all([push(), push()]);
    assert.equal(pushes.length, 1);
  });

  test('drops dead registrations and does not count them as sent', async () => {
    device('d1', 'dead');
    tokenErrors.dead = 'messaging/registration-token-not-registered';
    await push();
    assert.equal(db['users/bob/devices/d1'], undefined);
    assert.equal(db[PATH].isPushSent, false);
  });

  test('group invite replies follow the Groups setting, not Shared accounts', async () => {
    device('d1', 'a');
    db[PATH].type = 'ACCOUNT_INVITE_ACCEPTED';
    db['users/bob'].notificationPreferences = { groupActivity: true, transactionUpdates: false };
    await push();
    assert.equal(pushes.length, 1);
    db[PATH].isPushSent = false;
    db['users/bob'].notificationPreferences = { groupActivity: false, transactionUpdates: true };
    await push();
    assert.equal(pushes.length, 1);
  });
});

test('the push worker shows nothing itself and opens the right page', async () => {
  const source = readFileSync(`${__dirname}/../../public/firebase-messaging-sw.js`, 'utf8');
  const listeners = [];
  const messages = [];
  const opened = [];
  let windows = [];
  let scripts = 0;
  const self = {
    location: { origin: 'https://app.test' },
    addEventListener: (type, run) => listeners.push({ type, run, scripts }),
  };
  vm.runInNewContext(source, {
    self,
    URL,
    importScripts: () => void scripts++,
    // No onBackgroundMessage and no showNotification: using either would throw here.
    firebase: { initializeApp() {}, messaging: () => ({}) },
    clients: { matchAll: async () => windows, openWindow: async (url) => opened.push(url) },
  });
  const click = async (deepLink) => {
    let done;
    await listeners[0].run({
      stopImmediatePropagation() {},
      notification: { close() {}, data: { FCM_MSG: { data: { deepLink } } } },
      waitUntil: (p) => (done = p),
    });
    await done;
  };
  // Firebase's handler swallows clicks, so ours has to be there first.
  assert.equal(listeners[0].type, 'notificationclick');
  assert.equal(listeners[0].scripts, 0);

  await click('/user/groups/g');
  await click('https://evil.test/x');
  assert.deepEqual(opened, ['https://app.test/user/groups/g', 'https://app.test/user/notifications']);

  windows = [
    { url: 'https://app.test/user/dashboard', postMessage: (m) => messages.push(m), focus() {} },
  ];
  await click('/user/groups/g');
  assert.equal(messages[0].link, '/user/groups/g');
});
