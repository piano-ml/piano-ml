import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { PracticeTake } from '../../../core/api';
import { accuracyOf, flowOf } from '../../service/take-stats';

type ArcKind = 'clean' | 'late' | 'wrong' | 'missed';

interface Arc {
  kind: ArcKind;
  /** Length, in hundredths of the circle (pathLength 100). */
  length: number;
  /** Rotation of the arc's start, in degrees (12 o'clock first). */
  rotate: number;
  /** When it starts filling, in seconds: the arcs fill one after the other. */
  delay: number;
}

/** How long one arc takes to fill: a beat, within bounds that keep a slow or fast tempo readable. */
const segmentSecondsOf = (beatSeconds: number) => Math.min(0.6, Math.max(0.25, beatSeconds));

const percent = (share: number | null) => share == null ? 0 : Math.round(share * 100);

/**
 * The end of a take, in the count-in's look (beat-indicator): a ring of the take's notes in the score's colors
 * (clean, late, wrong, missed), filled arc by arc at the beat. In the middle, the lower of flow and accuracy: flow
 * (the clean arc), never above accuracy (the clean and late arcs), as late notes are hits too. It counts up, with
 * its change since the previous take on the same bars; accuracy is below. Compact, it sits in a corner.
 * Animations are CSS only.
 */
@Component({
  selector: 'app-take-summary',
  standalone: true,
  templateUrl: './take-summary.component.html',
  styleUrl: './take-summary.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.take-summary-compact]': 'compact()',
    '(click)': 'toggle.emit()',
  },
})
export class TakeSummaryComponent {
  readonly take = input.required<PracticeTake>();
  readonly previous = input<PracticeTake | null>(null);
  /** Quarter notes per minute, as the workbench shows the tempo. */
  readonly bpm = input<number>();
  readonly compact = input(false);
  /** A tap: full size to compact, and back. */
  readonly toggle = output<void>();

  protected readonly figures = computed(() => {
    const { notesExpected = 0, notesHit = 0, notesWrong = 0, waits = 0 } = this.take();
    const flow = percent(flowOf(notesExpected, notesHit, notesWrong, waits));
    const previous = this.previous();
    const delta = previous
      ? flow - percent(flowOf(previous.notesExpected ?? 0, previous.notesHit ?? 0, previous.notesWrong ?? 0, previous.waits ?? 0))
      : null;
    return {
      accuracy: percent(accuracyOf(notesExpected, notesHit, notesWrong)),
      flow,
      delta,
      /** The change of flow, in points: ▲ +6, ▼ −3, = 0. */
      deltaText: delta == null ? '' : delta > 0 ? `▲ +${delta}` : delta < 0 ? `▼ −${-delta}` : '= 0',
      counts: {
        clean: Math.max(0, notesHit - waits),
        late: Math.min(waits, notesHit),
        wrong: notesWrong,
        missed: Math.max(0, notesExpected - notesHit),
      } satisfies Record<ArcKind, number>,
    };
  });

  protected readonly segmentSeconds = computed(() => segmentSecondsOf(60 / (this.bpm() || 120)));

  protected readonly arcs = computed<Arc[]>(() => {
    const { counts } = this.figures();
    const total = counts.clean + counts.late + counts.wrong + counts.missed;
    const arcs: Arc[] = [];
    let start = 0;
    for (const kind of ['clean', 'late', 'wrong', 'missed'] as const) {
      const length = total > 0 ? (100 * counts[kind]) / total : 0;
      if (length > 0) {
        arcs.push({ kind, length, rotate: -90 + start * 3.6, delay: arcs.length * this.segmentSeconds() });
        start += length;
      }
    }
    return arcs;
  });

  /** When the ring is full: the number lands then. */
  protected readonly fillSeconds = computed(() => this.arcs().length * this.segmentSeconds());

  protected readonly ariaLabel = computed(() => {
    const { accuracy, flow, delta } = this.figures();
    const signed = delta != null && delta > 0 ? `+${delta}` : `${delta}`;
    const change = delta == null ? '' : `, ${$localize`:@@takeSummary.change:${signed}:delta: since the last take`}`;
    return `${$localize`:@@takeSummary.label:Take: flow ${flow}:flow: %, accuracy ${accuracy}:accuracy: %`}${change}`;
  });
}
