import { TestBed } from '@angular/core/testing';
import { Firestore } from '@angular/fire/firestore';
import { FirestoreCacheService } from './firestore-cache.service';

it('a failing cache delete is reported but never blocks sign-out', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  TestBed.configureTestingModule({ providers: [{ provide: Firestore, useValue: {} }] });
  await expect(TestBed.inject(FirestoreCacheService).clear()).resolves.toBeUndefined();
  expect(error).toHaveBeenCalled();
});
