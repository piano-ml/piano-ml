package org.pianoml.backend.coach.tools;

import org.pianoml.backend.coach.CoachArgs;
import org.pianoml.backend.coach.CoachToolException;
import org.pianoml.backend.coach.CoachToolHandler;
import org.pianoml.backend.model.ScoreApiInfo;
import org.pianoml.backend.security.GrantPrincipal;
import org.springframework.stereotype.Component;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * get_passage: the notes of a few measures, per hand, as text (see {@link PassageReader}). The teacher looks at the
 * passage before explaining it: the leap, the fingering, the rhythm, the dynamics.
 */
@Component
public class GetPassageTool implements CoachToolHandler {

  /** A passage, not the score: enough to explain a phrase. */
  static final int MAX_SPAN = 8;

  private final LibraryData library;

  public GetPassageTool(LibraryData library) {
    this.library = library;
  }

  @Override
  public String name() {
    return "get_passage";
  }

  @Override
  public Object execute(GrantPrincipal principal, Map<String, Object> arguments) {
    CoachArgs args = new CoachArgs(arguments);
    int from = args.integer("fromMeasure", 1);
    int to = args.integer("toMeasure", from + 3);
    if (to < from) {
      throw CoachToolException.invalidArgument("toMeasure must not be before fromMeasure.");
    }
    if (to - from + 1 > MAX_SPAN) {
      throw CoachToolException.invalidArgument("At most " + MAX_SPAN + " measures at a time.");
    }
    ScoreApiInfo score = library.score(args);
    byte[] xml = library.musicXml(score).orElseThrow(() ->
      new CoachToolException("NO_NOTATION", "This score has no notation to read. get_score_harmony may still have its chords."));
    PassageReader.Passage passage;
    try {
      passage = PassageReader.read(xml, from, to);
    } catch (PassageReader.UnreadableException e) {
      throw new CoachToolException("NO_NOTATION", e.getMessage());
    }
    if (from > passage.measureCount()) {
      throw CoachToolException.invalidArgument("The score has " + passage.measureCount() + " measures.");
    }
    Map<String, Object> data = new LinkedHashMap<>();
    data.put("measureCount", passage.measureCount());
    data.put("key", passage.key());
    data.put("time", passage.time());
    data.put("legend", PassageReader.LEGEND);
    data.put("measures", passage.measures());
    return data;
  }
}
