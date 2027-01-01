import { afterNextRender, Component, computed, ElementRef, inject, Injector, model, signal, viewChild } from '@angular/core';
import { Auth } from '@angular/fire/auth';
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
import { addedInReply, changesOther, runCommand } from '../engine/commands';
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
import { RecordingBar } from './recording-bar';

type Step = 'ready' | 'working' | 'password';
const LANGUAGE_KEY = 'fintrackr-quick-add-language';

/** Files still to read, and what came out of the ones before them. */
interface FileQueue {
  files: File[];
  entries: DraftEntry[];
  notes: string[];
}

@Component({
  selector: 'app-quick-add',
  imports: [FormsModule, Icon, Modal, RecordingBar],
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
  readonly step = signal<Step>('ready');
  /** The one text box: new entries, an answer, or a change to the list. */
  readonly text = signal('');
  /** The last recording that was understood, to compare with the rows. */
  readonly said = signal('');
  readonly password = signal('');
  readonly passwordWrong = signal(false);
  readonly progress = signal('');
  readonly error = signal('');
  readonly notes = signal<string[]>([]);
  readonly entries = signal<DraftEntry[]>([]);
  readonly editing = signal<number | null>(null);
  readonly saving = signal(false);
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
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  private readonly injector = inject(Injector);
  private queue: FileQueue | null = null;
  /** Statement rows that were read, and the entry each became. */
  private readonly seen = new Map<string, number>();
  /** Words in the box that came from the mic. Left there when not understood, until the next recording. */
  private readonly spoken = signal('');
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
    if (this.recording()) return 'Listening…';
    const hold = this.speech.supported ? 'Hold the mic or type: ' : '';
    switch (this.question()?.field) {
      case undefined:
        return this.entries().length
          ? 'Add more, or "make lunch 250"'
          : `${hold}450 lunch, 1200 electricity by card`;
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
  readonly isStatement = computed(() => this.entries().some((e) => e.origin === 'statement' && isOpen(e)));
  readonly needsBalanceAnswer = computed(() => this.isStatement() && this.balanceIncluded() === null);
  readonly busy = computed(() => this.saving() || this.step() !== 'ready');
  readonly recording = computed(() => ['starting', 'listening'].includes(this.speech.state()));
  /** The box, or the words of a running recording as they are recognised. */
  readonly shownText = computed(() => (this.speech.state() === 'off' ? this.text() : this.speech.heard()));
  /** Typed text is waiting: the mic button becomes "Add". */
  readonly typing = computed(() => !!this.text().trim() && this.text() !== this.spoken());
  readonly canReset = computed(
    () => !this.saving() && (this.step() !== 'ready' || !!this.entries().length || !!this.text() || !!this.error()),
  );

  // ─── Getting text in ───────────────────────────────────────────────────────

  setLanguage(code: string): void {
    this.language.set(code);
    try {
      localStorage.setItem(LANGUAGE_KEY, code);
    } catch {
      /* private mode: the choice lasts until the page closes */
    }
  }

  holdMic(event?: PointerEvent): void {
    if (this.busy() || this.typing() || (event && event.button !== 0)) return;
    // Keeps the button "held" when the finger slides off it.
    (event?.target as Element | undefined)?.setPointerCapture?.(event!.pointerId);
    this.error.set('');
    this.text.set('');
    this.speech.hold(this.language(), (heard) => {
      this.spoken.set(heard);
      this.text.set(heard);
      void this.send().then(() => !this.text() && this.said.set(heard));
    });
  }

  holdKey(event: Event): void {
    event.preventDefault();
    if (!(event as KeyboardEvent).repeat) this.holdMic();
  }

  /** Screen readers click without holding: the first click starts, the next one stops. */
  clickMic(event: MouseEvent): void {
    if (event.detail !== 0) return;
    if (this.recording()) this.speech.release();
    else this.holdMic();
  }

  onEnter(event: Event): void {
    if ((event as KeyboardEvent).isComposing || (event as KeyboardEvent).shiftKey) return;
    event.preventDefault();
    void this.send();
  }

  /** Reads what is in the box, typed or spoken, into the list. */
  async send(): Promise<void> {
    const value = this.text();
    if (this.busy() || this.speech.state() !== 'off' || !value.trim()) return;
    this.said.set('');
    if (this.entries().length) this.sendReply(value);
    else await this.readText();
  }

  /** The button at the bottom. Closing would lose text that isn't in the list yet. */
  create(): void {
    if (this.typing()) this.error.set('Tap Add to include your text, or clear it first.');
    else void this.save();
  }

  private async readText(): Promise<void> {
    await this.attempt('Reading…', async () => {
      const entries = parseSentence(this.text(), this.ctx());
      if (!entries.length) {
        throw new QuickAddError('Not added: I couldn\'t find an amount or an item. Try "450 lunch".');
      }
      this.addSpoken(entries);
      this.cleared();
    });
  }

  async onFiles(input: HTMLInputElement): Promise<void> {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files.length) return;
    this.queue = { files, entries: [], notes: [] };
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
          this.showEnd();
          return;
        }
        if (stale()) return;
        password = undefined;
        q.files.shift();
        q.notes.push(...result.notes);
        // Two screenshots of one statement often overlap. Same row, same balance: once is enough.
        const before = [...this.entries(), ...q.entries];
        const listed = new Set(before.map((e) => e.id));
        const key = (e: DraftEntry) => {
          const balance = result.balances.get(e.id);
          return balance == null ? null : rowKey(e, balance);
        };
        const fresh = result.entries.filter((e) => !listed.has(this.seen.get(key(e) ?? '') ?? -1));
        for (const e of fresh) {
          const k = key(e);
          if (k) this.seen.set(k, e.id);
        }
        if (result.isStatement) markOverlap(fresh, before, result.balances);
        q.entries.push(...fresh);
      }
      await this.findDuplicates(q.entries);
      if (stale()) return;
      this.queue = null;
      this.notes.update((notes) => [...new Set([...notes, ...q.notes])]);
      if (q.entries.some((e) => e.origin === 'statement')) this.balanceIncluded.set(null);
      this.append(q.entries);
      if (!q.entries.length) throw new QuickAddError('Everything in this file is already in the list.');
    });
  }

  /** Runs one reading step with the spinner, and shows a message if it fails. */
  private async attempt(label: string, work: (stale: () => boolean) => Promise<void>): Promise<void> {
    const run = this.run;
    const stale = () => run !== this.run;
    this.error.set('');
    this.progress.set(label);
    this.step.set('working');
    this.showEnd();
    try {
      await this.loadContext();
      if (stale()) return;
      await work(stale);
      if (!stale() && this.step() === 'working') this.step.set('ready');
    } catch (e) {
      if (stale()) return;
      if (!(e instanceof QuickAddError)) console.error(e);
      this.queue = null;
      this.error.set(e instanceof QuickAddError ? e.message : 'Not added: something went wrong while reading this.');
      this.step.set('ready');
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

  private addSpoken(entries: DraftEntry[]): void {
    noteRepeats(entries, this.history());
    this.append(entries);
  }

  /** New rows go below the ones already there. */
  private append(entries: DraftEntry[]): void {
    this.entries.update((list) => [...list, ...entries]);
    this.showEnd();
  }

  /** The newest rows and anything to answer are at the end of the list, next to the text box. */
  private showEnd(): void {
    afterNextRender(
      () => {
        const list = this.list()?.nativeElement;
        if (list) list.scrollTop = list.scrollHeight;
      },
      { injector: this.injector },
    );
  }

  // ─── Follow-ups and corrections ────────────────────────────────────────────

  /** Typed, spoken or tapped: an answer if something was asked, or else a change to the list. */
  sendReply(value: string): void {
    if (!value.trim() || this.busy()) return;
    const question = this.question();
    if (!question) return this.sendCommand(value);
    const added = addedInReply(this.entries(), question, value, this.ctx());
    if (added.length) {
      this.addSpoken(added);
      return this.cleared();
    }
    // "remove lunch" also makes sense while a question about something else is open.
    const command = runCommand(this.entries(), value, this.ctx());
    if (command?.do === 'change' && changesOther(this.entries(), command.entries, question)) return this.sendCommand(value);
    const next = applyAnswer(this.entries(), question, value, this.ctx());
    if (next) return this.accept(question, next);
    if (command?.do === 'change' || command?.do === 'add') return this.sendCommand(value);

    this.wrongAnswers++;
    if (this.wrongAnswers >= 2) {
      // Asking a third time won't help: open the entry so it can be filled in by hand.
      this.editing.set(question.entryIds[0]);
      this.error.set('Still not clear. Fill it in on its row.');
      afterNextRender(
        () => this.list()?.nativeElement.querySelector('[aria-expanded="true"]')?.scrollIntoView({ block: 'start' }),
        { injector: this.injector },
      );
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
    this.showEnd();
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
        noteRepeats(command.entries.slice(this.entries().length), this.history());
        if (command.entries.length > this.entries().length) this.showEnd();
        this.entries.set(command.entries);
        return this.cleared();
      case 'add':
        this.addSpoken(command.added);
        return this.cleared();
      case 'ask':
        return this.error.set('Which one? Say its name too, like "make lunch 250".');
      default: {
        // "bought milk": no amount yet, so it is asked for, like in the first recording.
        const added = parseSentence(value, this.ctx());
        if (!added.length) {
          return this.error.set('I didn\'t get that. Try "make lunch 250", "remove petrol" or "150 chai".');
        }
        this.addSpoken(added);
        return this.cleared();
      }
    }
  }

  private cleared(): void {
    this.text.set('');
    this.spoken.set('');
    this.error.set('');
    this.speech.error.set('');
    this.wrongAnswers = 0;
  }

  skipQuestion(): void {
    for (const id of this.question()?.entryIds ?? []) this.patch(id, { selected: false });
    this.cleared();
    this.showEnd();
  }

  remove(id: number): void {
    this.entries.update((list) => list.filter((e) => e.id !== id));
    if (!this.entries().length) this.reset();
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

  /** Back from the password question; the list stays. */
  cancelFiles(): void {
    this.queue = null;
    this.password.set('');
    this.step.set('ready');
  }

  /** Empties everything, and drops what is still being read. */
  reset(): void {
    this.run++;
    this.speech.cancel();
    this.queue = null;
    this.seen.clear();
    this.entries.set([]);
    this.notes.set([]);
    this.balanceIncluded.set(null);
    this.editing.set(null);
    this.password.set('');
    this.said.set('');
    this.cleared();
    this.step.set('ready');
  }

  // ─── Saving ────────────────────────────────────────────────────────────────

  async save(): Promise<void> {
    const account = this.account();
    if (this.busy() || !account || this.needsBalanceAnswer() || !this.readyCount()) return;
    this.speech.cancel();
    this.saving.set(true);
    this.error.set('');
    try {
      const { saved, failed } = await this.saver.saveAll(this.entries(), {
        account,
        categories: this.categories(),
        groups: this.groups(),
        statementInBalance: this.balanceIncluded() === true,
        onChange: (id, patch) => this.patch(id, patch),
      });
      if (saved) {
        this.notifier.success(saved === 1 ? '1 transaction added.' : `${saved} transactions added.`);
        this.events.saved$.next();
      }
      if (failed) this.error.set(`${failed} not added. Tap create to try again.`);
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
    this.reset();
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
