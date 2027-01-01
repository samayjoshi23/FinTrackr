import { TestBed } from '@angular/core/testing';
import { Auth } from '@angular/fire/auth';
import { Firestore } from '@angular/fire/firestore';
import { deleteApp, initializeApp } from 'firebase/app';
import { disableNetwork, doc, getDocFromCache, getFirestore, setDoc } from 'firebase/firestore';
import { IndexedDbCacheService } from '../../core/offline/indexed-db-cache.service';
import { NetworkService } from '../../core/offline/network.service';
import { OfflineCrudService } from '../../core/offline/offline-crud.service';
import { AccountsService } from '../accounts/accounts.service';
import { BudgetsService } from './budgets.service';

it('a removed category limit is removed from the saved plan too', async () => {
  // The real Firestore client, offline: writes land in its memory cache and never resolve.
  const app = initializeApp({ projectId: 'demo-test', apiKey: 'x', appId: 'x' }, 'budget-plan');
  const db = getFirestore(app);
  await disableNetwork(db);
  const ref = doc(db, 'budgetPlans/a1');
  void setDoc(ref, { accountId: 'a1', monthlyBudget: 5000, categoryBudgets: { c1: 2000, c2: 700 } });

  TestBed.configureTestingModule({
    providers: [
      { provide: Firestore, useValue: db },
      ...[Auth, NetworkService, IndexedDbCacheService, OfflineCrudService, AccountsService].map(
        (provide) => ({ provide, useValue: {} }),
      ),
    ],
  });
  void TestBed.inject(BudgetsService).applyPendingBudgetPlanUpdate('a1', {
    monthlyBudget: 5000,
    categoryBudgets: { c1: 2000 },
  });

  const saved = (await getDocFromCache(ref)).data();
  expect(saved).toMatchObject({ accountId: 'a1', monthlyBudget: 5000 });
  expect(saved?.['categoryBudgets']).toEqual({ c1: 2000 });
  await deleteApp(app);
});
