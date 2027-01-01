import { CommonModule } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Icon } from '../../../../shared/components/icon/icon';
import { ConfirmPrompt } from '../../../../shared/components/confirm-prompt/confirm-prompt';
import { AccountsService } from '../../../accounts/accounts.service';
import { CategoriesService } from '../../categories.service';
import { ReportsService } from '../../../reports/reports.service';
import { NotifierService } from '../../../../shared/components/notifier/notifier.service';
import { Category } from '../../types';

@Component({
  selector: 'app-categories',
  imports: [CommonModule, Icon, ConfirmPrompt],
  templateUrl: './categories.html',
  styleUrl: './categories.css',
})
export class Categories {
  private readonly router = inject(Router);
  private readonly accountsService = inject(AccountsService);
  private readonly categoriesService = inject(CategoriesService);
  private readonly reportsService = inject(ReportsService);
  private readonly notifier = inject(NotifierService);
  
  isAccountOwner = signal<boolean>(this.accountsService.isOwnerOfSelectedAccount() ?? false);
  categories = signal<Category[]>([]);
  loading = signal(true);
  deletePromptOpen = signal(false);
  deletingCategory = signal<Category | null>(null);
  deleting = signal(false);

  async ngOnInit() {
    this.loading.set(true);
    try {
      const account = await this.accountsService.getSelectedAccount();
      if (!account) return;
      const rows = await this.categoriesService.getCategories().catch(() => []);
      this.categories.set(rows ?? []);
    } finally {
      this.loading.set(false);
    }
  }

  onNew() {
    this.router.navigateByUrl('/user/categories/new');
  }

  onEdit(c: Category) {
    this.router.navigateByUrl(`/user/categories/edit/${c.uid}`);
  }

  onDeleteRequest(event: Event, c: Category): void {
    event.stopPropagation();
    this.deletingCategory.set(c);
    this.deletePromptOpen.set(true);
  }

  async onDeleteConfirmed(agreed: boolean): Promise<void> {
    if (!agreed) {
      this.deletingCategory.set(null);
      return;
    }
    const cat = this.deletingCategory();
    if (!cat || this.deleting()) return;

    this.deleting.set(true);
    try {
      await this.categoriesService.deleteCategory(cat.uid);
      // Category deletes remove the phantom budget line from the plan and can
      // affect any materialized future month too, not just the current one.
      await this.reportsService.rebuildCurrentAndFutureReports();
      this.categories.update((list) => list.filter((c) => c.uid !== cat.uid));
      this.notifier.success('Category deleted.');
    } catch (e) {
      console.error(e);
      this.notifier.error('Could not delete category.');
    } finally {
      this.deleting.set(false);
      this.deletePromptOpen.set(false);
      this.deletingCategory.set(null);
    }
  }

  goBack(): void {
    this.router.navigateByUrl('/user/dashboard');
  }
}
