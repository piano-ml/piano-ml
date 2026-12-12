package org.pianoml.backend.coach.tools;

import org.pianoml.backend.coach.CoachArgs;
import org.pianoml.backend.coach.CoachToolException;
import org.pianoml.backend.coach.CoachToolHandler;
import org.pianoml.backend.security.GrantPrincipal;
import org.pianoml.backend.service.CoachNoteService;
import org.springframework.stereotype.Component;

import java.util.Map;

/** delete_coach_note: a note that no longer holds (a goal reached, a plan changed). */
@Component
public class DeleteCoachNoteTool implements CoachToolHandler {

  private final CoachNoteService notes;

  public DeleteCoachNoteTool(CoachNoteService notes) {
    this.notes = notes;
  }

  @Override
  public String name() {
    return "delete_coach_note";
  }

  @Override
  public Object execute(GrantPrincipal principal, Map<String, Object> arguments) {
    if (!notes.delete(principal.userId(), new CoachArgs(arguments).uuid("noteId"))) {
      throw new CoachToolException("NOTE_NOT_FOUND", "No note with this id. get_context lists the notes.");
    }
    return Map.of("deleted", true);
  }
}
