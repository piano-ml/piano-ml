import { Injectable, signal } from '@angular/core';

/** What the question card shows. */
export interface QuestionView {
  id: string;
  /** A short reminder of the question, or '' (the question is asked in the chat). */
  prompt: string;
  /** Keys lit as a hint, and those played so far (names with sharps). */
  hint: string[];
  played: string[];
  lowest: string;
  highest: string;
  canReplay: boolean;
  /** Set once the answer is complete: true or false with a check, null without. */
  verdict: boolean | null | undefined;
}

/**
 * The state of the question card, apart from KeyQuestionService: the card lives in the app root (any page), and
 * must not pull the player and its audio into the first download. KeyQuestionService, loaded with the coach's tools,
 * fills it and handles the buttons.
 */
@Injectable({ providedIn: 'root' })
export class KeyQuestionView {
  readonly view = signal<QuestionView | null>(null);
  private actions: { giveUp(): void; replay(): void } | null = null;

  connect(actions: { giveUp(): void; replay(): void }): void {
    this.actions = actions;
  }

  giveUp(): void {
    this.actions?.giveUp();
  }

  replay(): void {
    this.actions?.replay();
  }
}
