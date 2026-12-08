import { AfterViewChecked, ChangeDetectionStrategy, Component, ElementRef, HostListener, PLATFORM_ID, ViewChild, inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import PianoKeys from '@jesperdj/pianokeys';
import { KeyQuestionView } from './key-question-view';

const HINT_COLOR = '#60a5fa';
const PLAYED_COLOR = '#34d399';

/**
 * The coach's question at the keyboard, over any page (docs/coach-key-questions.md): the prompt, an on-screen
 * keyboard with the hint keys and the keys played, Hear it again (ear training) and I don't know.
 */
@Component({
  selector: 'app-question-card',
  templateUrl: './question-card.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QuestionCardComponent implements AfterViewChecked {
  protected readonly questions = inject(KeyQuestionView);
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));

  @ViewChild('keys') private keysElement?: ElementRef<HTMLElement>;
  private keyboard: PianoKeys.Keyboard | null = null;
  /** The question and range the keyboard was drawn for, and the keys it shows filled. */
  private drawnFor = '';
  private filled = new Set<string>();

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.questions.view()?.verdict === undefined) {
      this.questions.giveUp();
    }
  }

  ngAfterViewChecked(): void {
    const view = this.questions.view();
    const element = this.keysElement?.nativeElement;
    if (!this.isBrowser || !view || !element) {
      this.keyboard = null;
      this.drawnFor = '';
      return;
    }
    const key = `${view.id}:${view.lowest}:${view.highest}`;
    if (key !== this.drawnFor) {
      element.replaceChildren();
      this.keyboard = new PianoKeys.Keyboard(element, { lowest: view.lowest, highest: view.highest, keyHeight: 90 });
      this.drawnFor = key;
      this.filled.clear();
    }
    const wanted = new Map<string, string>(view.hint.map(name => [name, HINT_COLOR]));
    view.played.forEach(name => wanted.set(name, PLAYED_COLOR));
    for (const name of this.filled) {
      if (!wanted.has(name)) this.keyboard?.clearKey(name);
    }
    wanted.forEach((color, name) => this.keyboard?.fillKey(name, color));
    this.filled = new Set(wanted.keys());
  }
}
