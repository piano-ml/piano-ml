package org.pianoml.backend.coach.tools;

import org.pianoml.backend.coach.CoachArgs;
import org.pianoml.backend.coach.CoachToolException;
import org.pianoml.backend.coach.CoachToolHandler;
import org.pianoml.backend.entity.CoachNote;
import org.pianoml.backend.security.GrantPrincipal;
import org.pianoml.backend.service.CoachNoteService;
import org.springframework.stereotype.Component;

import java.util.Map;

/** save_coach_note: the teacher's notebook. get_context returns the latest notes to the next conversation. */
@Component
public class SaveCoachNoteTool implements CoachToolHandler {

  private final CoachNoteService notes;

  public SaveCoachNoteTool(CoachNoteService notes) {
    this.notes = notes;
  }

  @Override
  public String name() {
    return "save_coach_note";
  }

  @Override
  public Object execute(GrantPrincipal principal, Map<String, Object> arguments) {
    String text = new CoachArgs(arguments).string("text");
    if (text == null || text.isBlank()) {
      throw CoachToolException.invalidArgument("text must not be empty.");
    }
    CoachNote note = notes.add(principal.userId(), principal.clientName(), text);
    return Map.of("noteId", note.getId().toString(), "kept", CoachNoteService.MAX_NOTES);
  }
}
