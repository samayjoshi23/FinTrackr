/**
 * FinTrackr Cloud Functions entry point.
 *
 * Functions exported here:
 *   - onNotificationCreate   : Firestore trigger → send FCM push on new notification
 *   - scheduledDailyNotifications : Cron (daily 09:00 IST) → generate system notifications
 */

import './global-options';
import { initializeApp } from 'firebase-admin/app';

// Initialize once at cold start
initializeApp();

export { onNotificationCreate } from './notification-trigger';
export { scheduledDailyNotifications } from './scheduled-notifications';
export {
  onAccountCreated,
  onAccountUpdated,
  respondAccountInvite,
  addAccountMember,
  removeAccountMember,
  resendAccountInvite,
} from './account-invites';
export { sendGroupInvite, respondGroupInvite } from './group-invites';
export { recordGroupSettlement, notifyGroupExpense } from './group-transactions';
export { onGroupExpenseWritten } from './group-expense-sync';
export { onUserProfileWrite, findUserByEmail } from './user-directory';
export { deleteUserAccount } from './delete-user-account';
export { deleteAccountCascade } from './delete-account-cascade';
