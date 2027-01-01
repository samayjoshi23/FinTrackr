import { ComponentRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PrivacyPreferencesService } from '../../../../core/services/privacy-preferences.service';
import { ExpenseDetailModal } from './expense-detail-modal';

describe('who can edit or delete a group expense', () => {
  let modal: ComponentRef<ExpenseDetailModal>;
  const allowed = (uid: string, createdBy?: string) => {
    modal.setInput('currentUserId', uid);
    modal.setInput('expense', { id: 'e', paidById: 'payer', createdBy, splits: [] });
    return modal.instance.canModify();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        { provide: PrivacyPreferencesService, useValue: { hideBalances: () => false } },
      ],
    });
    TestBed.overrideComponent(ExpenseDetailModal, { set: { template: '', imports: [] } });
    modal = TestBed.createComponent(ExpenseDetailModal).componentRef;
    modal.setInput('groupCreatorId', 'creator');
  });

  it('allows whoever added it and the group creator', () => {
    expect(allowed('author', 'author')).toBe(true);
    expect(allowed('creator', 'author')).toBe(true);
  });

  it('does not allow a payer who did neither', () => expect(allowed('payer', 'author')).toBe(false));

  it('leaves old expenses without an author to the group creator', () => {
    expect(allowed('payer')).toBe(false);
    expect(allowed('creator')).toBe(true);
  });
});
