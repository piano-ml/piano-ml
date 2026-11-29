import { TestBed } from '@angular/core/testing';
import type { PracticeTake } from '../../../core/api';
import { TakeSummaryComponent } from './take-summary.component';

/** The end of a take: the score's colors on a ring, flow (the lower figure) in the middle, its change, and accuracy. */
describe('TakeSummaryComponent', () => {
  const take = (overrides: Partial<PracticeTake> = {}): PracticeTake =>
    ({ notesExpected: 10, notesHit: 8, notesWrong: 2, waits: 2, measureStart: 3, measureEnd: 8, ...overrides });

  function render(current: PracticeTake, previous: PracticeTake | null = null) {
    const fixture = TestBed.createComponent(TakeSummaryComponent);
    fixture.componentRef.setInput('take', current);
    fixture.componentRef.setInput('previous', previous);
    fixture.componentRef.setInput('bpm', 60);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }
  const text = (el: HTMLElement, selector: string) => el.querySelector(selector)?.textContent?.trim();

  it('shows flow, accuracy and one arc per kind of note, in the score colors', () => {
    const el = render(take()); // 12 notes: 6 clean, 2 late, 2 wrong, 2 missed
    expect(el.querySelector('[role="img"]')!.getAttribute('aria-label')).toBe('Take: flow 50 %, accuracy 67 %');
    expect(text(el, '.take-accuracy')).toBe('Accuracy 67 %');
    expect(text(el, '.take-meta')).toContain('3–8');
    expect([...el.querySelectorAll('.take-arc')].map((arc) => arc.getAttribute('class'))).toEqual([
      'take-arc take-arc-clean', 'take-arc take-arc-late', 'take-arc take-arc-wrong', 'take-arc take-arc-missed',
    ]);
    expect(el.querySelector('.take-delta')).toBeNull(); // no previous take
  });

  it('leaves out the kinds of note the take has none of', () => {
    const el = render(take({ notesHit: 10, notesWrong: 0, waits: 0 }));
    expect(el.querySelectorAll('.take-arc')).toHaveLength(1);
    expect(text(el, '.take-accuracy')).toBe('Accuracy 100 %');
  });

  it('compares flow with the previous take, in points', () => {
    const better = render(take(), take({ notesHit: 6 })); // 50 % after 33 %
    expect(text(better, '.take-delta')).toBe('▲ +17');
    expect(better.querySelector('.take-delta-up')).not.toBeNull();
    expect(better.querySelector('[role="img"]')!.getAttribute('aria-label')).toContain('+17 since the last take');

    expect(text(render(take({ notesHit: 6 }), take()), '.take-delta')).toBe('▼ −17');
    expect(text(render(take(), take()), '.take-delta')).toBe('= 0');
  });
});
