import { ChangeDetectionStrategy, Component, LOCALE_ID, OnInit, inject, signal } from '@angular/core';
import { AccountGrantsService, type CoachNoteApiInfo } from '../../../core/api';

const ERROR_DELETE = $localize`:@@coach.notes.error:The notes could not be deleted. Try again later.`;

/**
 * The notes AI coaches kept about the user (coach, issue #414), on the account page: what assistants with the Coach
 * notes permission wrote down and read back in later conversations. The user reads and deletes them here.
 */
@Component({
  selector: 'app-coach-notes',
  templateUrl: './coach-notes.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CoachNotesComponent implements OnInit {
  private readonly api = inject(AccountGrantsService);
  private readonly locale = inject(LOCALE_ID);

  readonly notes = signal<CoachNoteApiInfo[]>([]);
  readonly loaded = signal(false);
  readonly confirmingAll = signal(false);
  readonly error = signal<string | null>(null);

  ngOnInit(): void {
    this.api.accountCoachNotesGet().subscribe({
      next: notes => {
        this.notes.set(notes);
        this.loaded.set(true);
      },
      error: () => this.loaded.set(true),
    });
  }

  delete(id: string): void {
    this.error.set(null);
    this.api.accountCoachNotesIdDelete(id).subscribe({
      next: () => this.notes.update(notes => notes.filter(note => note.id !== id)),
      error: () => this.error.set(ERROR_DELETE),
    });
  }

  deleteAll(): void {
    this.error.set(null);
    this.api.accountCoachNotesDelete().subscribe({
      next: () => {
        this.notes.set([]);
        this.confirmingAll.set(false);
      },
      error: () => this.error.set(ERROR_DELETE),
    });
  }

  date(iso: string): string {
    return new Intl.DateTimeFormat(this.locale, { dateStyle: 'medium' }).format(new Date(iso));
  }
}
