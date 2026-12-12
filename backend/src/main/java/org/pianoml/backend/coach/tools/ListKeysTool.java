package org.pianoml.backend.coach.tools;

import org.pianoml.backend.coach.CoachArgs;
import org.pianoml.backend.coach.CoachToolException;
import org.pianoml.backend.coach.CoachToolHandler;
import org.pianoml.backend.entity.User;
import org.pianoml.backend.model.*;
import org.pianoml.backend.security.GrantPrincipal;

import java.util.*;

/** Tool 19, list_keys: the keys of the library, in the spelling the key arguments accept. */
/* Not a registered tool since the merge of the library browsing tools: served through browse_library or get_composer. */
class ListKeysTool implements CoachToolHandler {

  private final LibraryData library;

  public ListKeysTool(LibraryData library) {
    this.library = library;
  }

  @Override
  public String name() {
    return "list_keys";
  }

  @Override
  public Object execute(GrantPrincipal principal, Map<String, Object> arguments) {
    return Map.of("keys", library.keys().stream().filter(Objects::nonNull).toList());
  }
}
