import { Component, computed, DestroyRef, inject, model, signal, viewChild } from '@angular/core';
import { Auth } from '@angular/fire/auth';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { date } from '../../../core/date';
import { Icon } from '../../../shared/components/icon/icon';
import { Modal } from '../../../shared/components/modal/modal';
import { NotifierService } from '../../../shared/components/notifier/notifier.service';
import { FORM_LIMITS } from '../../../shared/constants/form-limits';
import { Account } from '../../../shared/models/account.model';
import { Group } from '../../../shared/models/group.model';
import { TransactionRecord } from '../../../shared/models/transaction.model';
import { AccountsService } from '../../accounts/accounts.service';
import { CategoriesService } from '../../categories/categories.service';
import { Category } from '../../categories/types';
import { GroupsService } from '../../groups/groups.service';
import { TransactionsService } from '../../transactions/transactions.service';
import { paymentSourceOptions } from '../../transactions/types';
import { runCommand } from '../engine/commands';
import { markDuplicates, noteRepeats } from '../engine/duplicates';
import { applyAnswer, isOpen, isReady, missing, nextQuestion, Question, yesOrNo } from '../engine/questions';
import { parseSentence } from '../engine/sentence.parser';
import { sharesOf, sharesProblem } from '../engine/sharing';
import { DraftEntry, EntryKind, QuickAddError, RuleContext } from '../models';
import { QuickAddEvents } from '../quick-add-events.service';
import { QuickAddSaveService } from '../quick-add-save.service';
import { ACCEPTED_FILES, readDocument } from '../readers/document.reader';
import { nameKey } from '../rules/words';
import { PdfPasswordNeeded } from '../readers/pdf.reader';
import { SPEECH_LANGUAGES, SpeechReader } from '../readers/speech.reader';

type Step = 'input' | 'working' | 'password' | 'review';
const LANGUAGE_KEY = 'fintrackr-quick-add-language';

/** Files still to read, and what came out of the ones before them. */
interface FileQueue {
  files: File[];
  entries: DraftEntry[];
  notes: string[];
  seen: Set<string>;
  isStatement: boolean;
}

@Component({
  selector: 'app-quick-add',
  imports: [FormsModule, Icon, Modal, NgTemplateOutlet],
  providers: [SpeechReader],
  templateUrl: './quick-add.html',
})
export class QuickAdd {
  private readonly auth = inject(Auth);
  private readonly accountsService = inject(AccountsService);
  private readonly categoriesService = inject(CategoriesService);
  private readonly groupsService = inject(GroupsService);
  private readonly transactionsService = inject(TransactionsService);
  private readonly saver = inject(QuickAddSaveService);
  private readonly notifier = inject(NotifierService);
  readonly speech = inject(SpeechReader);

  readonly open = model(false);
  readonly step = signal<Step>('input');
  readonly text = signal('');
  readonly answer = signal('');
  readonly password = signal('');
  readonly passwordWrong = signal(false);
  readonly progress = signal('');
  readonly error = signal('');
  readonly notes = signal<string[]>([]);
  readonly entries = signal<DraftEntry[]>([]);
  readonly editing = signal<number | null>(null);
  readonly saving = signal(false);
  readonly isStatement = signal(false);
  /** Does the account balance already include the statement's entries? `null`: not answered. */
  readonly balanceIncluded = signal<boolean | null>(null);

  readonly languages = SPEECH_LANGUAGES;
  readonly language = signal<string>(savedLanguage());
  readonly payments = paymentSourceOptions;
  readonly accepted = ACCEPTED_FILES;
  readonly limits = FORM_LIMITS;
  /** Read again for every new list: an installed app may stay open overnight. */
  readonly today = signal(date().format('YYYY-MM-DD'));

  readonly categories = signal<Category[]>([]);
  readonly groups = signal<Group[]>([]);
  private readonly history = signal<TransactionRecord[]>([]);
  private readonly events = inject(QuickAddEvents);
  private readonly modal = viewChild.required(Modal);
  private readonly account = signal<Account | null>(null);
  private queue: FileQueue | null = null;
  private wrongAnswers = 0;
  /** Goes up when the pop-up closes, so late results of an earlier run are dropped. */
  private run = 0;

  readonly ctx = computed<RuleContext>(() => ({
    today: this.today(),
    categories: this.categories(),
    groups: this.groups().map((g) => ({
      id: g.id,
      name: g.name,
      members: g.members
        .filter((m) => m.isActive)
        .map((m) => ({ id: m.memberId, name: m.memberDisplayName })),
    })),
    me: this.auth.currentUser?.uid,
    history: this.history(),
  }));
  readonly placeholder = computed(() => {
    switch (this.question()?.field) {
      case undefined:
        return 'make lunch 250, remove petrol, 150 chai';
      case 'amount':
      case 'unusual':
        return 'Amount';
      case 'date':
        return '5 January or last Monday';
      default:
        return 'For example, groceries';
    }
  });
  readonly question = computed(() => nextQuestion(this.entries(), this.ctx(), (n) => this.money(n)));
  readonly questionsLeft = computed(() => this.entries().filter((e) => isOpen(e) && missing(e)).length);
  readonly readyCount = computed(() => this.entries().filter(isReady).length);
  readonly needsBalanceAnswer = computed(() => this.isStatement() && this.balanceIncluded() === null);

  constructor() {
    inject(DestroyRef).onDestroy(() => this.speech.cancel());
  }

  // ─── Getting text in ───────────────────────────────────────────────────────

  setLanguage(code: string): void {
    this.language.set(code);
    try {
      localStorage.setItem(LANGUAGE_KEY, code);
    } catch {
      /* private mode: the choice lasts until the page closes */
    }
  }

  toggleMic(): void {
    if (this.speech.listening()) return this.speech.stop();
    this.error.set('');
    this.speech.start(this.language(), (heard) => {
      if (this.step() === 'review') {
        this.sendReply(heard);
      } else {
        this.text.set(heard);
        void this.readText();
      }
    });
  }

  async readText(): Promise<void> {
    if (!this.text().trim()) return;
    await this.attempt('Reading…', async () => {
      const entries = parseSentence(this.text(), this.ctx());
      if (!entries.length) {
        throw new QuickAddError('Not added: I couldn\'t find an amount or an item. Try "450 lunch".');
      }
      noteRepeats(entries, this.history());
      this.show(entries, [], false);
    });
  }

  async onFiles(input: HTMLInputElement): Promise<void> {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files.length) return;
    this.queue = { files, entries: [], notes: [], seen: new Set(), isStatement: false };
    await this.readFiles();
  }

  async sendPassword(): Promise<void> {
    const password = this.password();
    this.password.set('');
    if (password) await this.readFiles(password);
  }

  private async readFiles(password?: string): Promise<void> {
    const q = this.queue;
    if (!q) return;
    await this.attempt('Opening…', async (stale) => {
      while (q.files.length) {
        let result;
        try {
          result = await readDocument(q.files[0], this.ctx(), {
            password,
            onProgress: (t) => !stale() && this.progress.set(t),
          });
        } catch (e) {
          if (!(e instanceof PdfPasswordNeeded)) throw e;
          if (stale()) return;
          this.passwordWrong.set(e.wrong);
          this.step.set('password');
          return;
        }
        if (stale()) return;
        password = undefined;
        q.files.shift();
        q.isStatement ||= result.isStatement;
        q.notes.push(...result.notes);
        // Two screenshots of one statement often overlap. Same row, same balance: once is enough.
        const isNew = (e: DraftEntry) => {
          const balance = result.balances.get(e.id);
          return balance == null || !q.seen.has(rowKey(e, balance));
        };
        const fresh = result.entries.filter(isNew);
        for (const e of fresh) {
          const balance = result.balances.get(e.id);
          if (balance != null) q.seen.add(rowKey(e, balance));
        }
        if (result.isStatement && q.entries.length) markOverlap(fresh, q.entries, result.balances);
        q.entries.push(...fresh);
      }
      await this.findDuplicates(q.entries);
      if (stale()) return;
      this.queue = null;
      this.show(q.entries, [...new Set(q.notes)], q.isStatement);
    });
  }

  /** Runs one reading step with the spinner, and returns to the start with a message if it fails. */
  private async attempt(label: string, work: (stale: () => boolean) => Promise<void>): Promise<void> {
    const run = this.run;
    const stale = () => run !== this.run;
    this.error.set('');
    this.progress.set(label);
    this.step.set('working');
    try {
      await this.loadContext();
      if (stale()) return;
      await work(stale);
    } catch (e) {
      if (stale()) return;
      if (!(e instanceof QuickAddError)) console.error(e);
      this.queue = null;
      this.error.set(e instanceof QuickAddError ? e.message : 'Not added: something went wrong while reading this.');
      this.step.set('input');
    }
  }

  private async loadContext(): Promise<void> {
    if (this.account()) return;
    const [account, categories, groups, history] = await Promise.all([
      this.accountsService.getSelectedAccount(),
      this.categoriesService.getCategories(),
      this.groupsService.getMyGroups().catch(() => [] as Group[]),
      this.transactionsService.getTransactions().catch(() => [] as TransactionRecord[]),
    ]);
    if (!account) throw new QuickAddError('Choose an account first.');
    const uid = this.auth.currentUser?.uid;
    this.categories.set(categories);
    this.groups.set(groups.filter((g) => g.members.some((m) => m.memberId === uid && m.isActive)));
    this.history.set(history);
    this.today.set(date().format('YYYY-MM-DD'));
    this.account.set(account);
  }

  private async findDuplicates(entries: DraftEntry[]): Promise<void> {
    const first = entries.map((e) => e.date).sort()[0];
    if (!first) return;
    const loaded = await this.transactionsService
      .ensureHistorySince(new Date(`${first}T00:00:00`))
      .catch(() => false);
    if (!loaded) this.queue?.notes.push("Older transactions aren't loaded, so some duplicates may not be marked.");
    this.history.set(await this.transactionsService.getTransactions());
    markDuplicates(entries, this.history());
  }

  private show(entries: DraftEntry[], notes: string[], isStatement: boolean): void {
    this.entries.set(entries);
    this.notes.set(notes);
    this.isStatement.set(isStatement);
    this.balanceIncluded.set(null);
    this.editing.set(null);
    this.answer.set('');
    this.wrongAnswers = 0;
    this.step.set('review');
  }

  // ─── Follow-ups and corrections ────────────────────────────────────────────

  /** Typed or spoken: an answer if something was asked, or else a change to the list. */
  sendReply(value: string): void {
    this.answer.set(value);
    if (!value.trim() || this.saving()) return;
    const question = this.question();
    if (!question) return this.sendCommand(value);
    const next = applyAnswer(this.entries(), question, value, this.ctx());
    if (next) return this.accept(question, next);
    // "remove lunch" also makes sense while a question is open.
    const command = runCommand(this.entries(), value, this.ctx());
    if (command?.do === 'change' || command?.do === 'add') return this.sendCommand(value);

    this.wrongAnswers++;
    if (this.wrongAnswers >= 2) {
      // Asking a third time won't help: open the entry so it can be filled in by hand.
      this.editing.set(question.entryIds[0]);
      this.error.set('Still not clear. Fill it in below.');
    } else {
      this.error.set("I didn't get that. Try again.");
    }
  }

  private accept(question: Question, next: DraftEntry[]): void {
    if (question.field === 'amount' || question.field === 'kind') {
      const changed = next.filter((e) => question.entryIds.includes(e.id) && e.origin !== 'speech');
      markDuplicates(changed, this.history());
    }
    this.entries.set(next);
    this.cleared();
  }

  private sendCommand(value: string): void {
    if (this.needsBalanceAnswer()) {
      const included = yesOrNo(value);
      if (included !== null) {
        this.balanceIncluded.set(included);
        return this.cleared();
      }
    }
    const command = runCommand(this.entries(), value, this.ctx());
    switch (command?.do) {
      case 'save':
        if (this.needsBalanceAnswer()) {
          this.error.set('Answer the balance question first.');
        } else {
          this.cleared();
          void this.save();
        }
        return;
      case 'change':
        this.entries.set(command.entries);
        return this.cleared();
      case 'add':
        noteRepeats(command.added, this.history());
        this.entries.update((list) => [...list, ...command.added]);
        return this.cleared();
      case 'ask':
        return this.error.set('Which one? Say its name too, like "make lunch 250".');
      default:
        return this.error.set('I didn\'t get that. Try "make lunch 250", "remove petrol" or "150 chai".');
    }
  }

  private cleared(): void {
    this.answer.set('');
    this.error.set('');
    this.wrongAnswers = 0;
  }

  skipQuestion(): void {
    for (const id of this.question()?.entryIds ?? []) this.patch(id, { selected: false });
    this.cleared();
  }

  patch(id: number, patch: Partial<DraftEntry>): void {
    this.entries.update((list) => list.map((e) => (e.id === id ? { ...e, ...patch } : e)));
  }

  setAmount(id: number, value: number | string | null): void {
    const amount = Number(value);
    this.entries.update((list) =>
      list.map((e) =>
        e.id === id
          ? {
              ...e,
              amount: amount > 0 ? amount : null,
              amountOptions: [],
              confirm: e.confirm.filter((c) => c !== 'amount'),
              check: e.origin === 'receipt' ? null : e.check,
            }
          : e,
      ),
    );
  }

  setKind(id: number, kind: EntryKind): void {
    this.patch(id, { kind, groupId: null, sharing: null, paidBy: null });
  }

  setDate(id: number, value: string): void {
    if (!value) return;
    this.entries.update((list) =>
      list.map((e) => (e.id === id ? { ...e, date: value, confirm: e.confirm.filter((c) => c !== 'date') } : e)),
    );
  }

  startAgain(): void {
    this.speech.cancel();
    this.queue = null;
    this.entries.set([]);
    this.error.set('');
    this.step.set('input');
  }

  // ─── Saving ────────────────────────────────────────────────────────────────

  async save(): Promise<void> {
    const account = this.account();
    if (this.saving() || !account || this.needsBalanceAnswer() || !this.readyCount()) return;
    this.speech.cancel();
    this.saving.set(true);
    this.error.set('');
    try {
      const { saved, failed } = await this.saver.saveAll(this.entries(), {
        account,
        categories: this.categories(),
        groups: this.groups(),
        moveBalance: !this.isStatement() || this.balanceIncluded() === false,
        onChange: (id, patch) => this.patch(id, patch),
      });
      if (saved) {
        this.notifier.success(saved === 1 ? '1 transaction added.' : `${saved} transactions added.`);
        this.events.saved$.next();
      }
      if (failed) this.error.set(`${failed} not added. Tap save to try again.`);
    } finally {
      this.saving.set(false);
    }
    if (!this.entries().some(isOpen)) {
      // Not `open.set(false)`: only the modal's own closing calls `onClosed`.
      this.modal().hide();
    }
  }

  onClosed(): void {
    const left = this.entries().filter((e) => isOpen(e) || e.blocked).length;
    if (left) this.notifier.show(left === 1 ? '1 transaction not added.' : `${left} transactions not added.`);
    this.run++;
    this.startAgain();
    this.text.set('');
    this.password.set('');
    this.account.set(null); // read fresh next time: another account may be selected
  }

  // ─── Display ───────────────────────────────────────────────────────────────

  money(n: number): string {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: this.account()?.currency || 'INR',
      maximumFractionDigits: 2,
      minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    }).format(n);
  }

  day(iso: string): string {
    if (iso === this.today()) return 'Today';
    return new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'short',
      ...(iso.slice(0, 4) === this.today().slice(0, 4) ? {} : { year: 'numeric' }),
    });
  }

  /** "Home: You ₹400, Riya ₹300. Paid by Amit" */
  splitText(e: DraftEntry): string {
    const group = this.ctx().groups.find((g) => g.id === e.groupId);
    if (!group?.members) return 'Group not chosen yet';
    const me = this.ctx().me ?? '';
    const first = (name: string) => name.split(' ')[0];
    const payer = e.paidBy && group.members.find((m) => e.paidBy!.includes(m.id));
    const paid = payer ? `. Paid by ${first(payer.name)}` : '';
    if (e.amount === null || sharesProblem(e)) return group.name + paid;
    const shares = sharesOf(e, group.members, me).filter((s) => s.amount);
    const text =
      shares.length > 6
        ? `${shares.length} people`
        : shares.map((s) => `${s.id === me ? 'You' : first(s.name)} ${this.money(s.amount)}`).join(', ');
    return `${group.name}: ${text}${paid}`;
  }
}

/** Lists without a balance: the same payment in two screenshots is unticked, not dropped. */
function markOverlap(fresh: DraftEntry[], before: DraftEntry[], balances: Map<number, number | null>): void {
  const key = (e: DraftEntry) => [e.date, e.kind, e.amount, nameKey(e.description)].join('|');
  const counts = new Map<string, number>();
  for (const e of before) counts.set(key(e), (counts.get(key(e)) ?? 0) + 1);
  for (const e of fresh) {
    const left = counts.get(key(e)) ?? 0;
    if (balances.get(e.id) != null || !left) continue;
    counts.set(key(e), left - 1);
    Object.assign(e, { duplicate: true, selected: false });
  }
}

const rowKey = (e: DraftEntry, balance: number) => [e.date, e.kind, e.amount, balance].join('|');

function savedLanguage(): string {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(LANGUAGE_KEY);
  } catch {
    /* private mode */
  }
  return SPEECH_LANGUAGES.find((l) => l.code === saved)?.code ?? SPEECH_LANGUAGES[0].code;
}
