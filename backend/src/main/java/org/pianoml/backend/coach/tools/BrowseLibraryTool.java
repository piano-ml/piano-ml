package org.pianoml.backend.coach.tools;

import org.pianoml.backend.coach.CoachArgs;
import org.pianoml.backend.coach.CoachToolException;
import org.pianoml.backend.coach.CoachToolHandler;
import org.pianoml.backend.security.GrantPrincipal;
import org.springframework.stereotype.Component;

import java.util.Map;

/**
 * browse_library: what the library offers by genre, by composer, or the keys it has scores in. One tool for three
 * rarely needed lists, so that their definitions do not weigh on every conversation.
 */
@Component
public class BrowseLibraryTool implements CoachToolHandler {

  private final ListGenresTool genres;
  private final ListComposersTool composers;
  private final ListKeysTool keys;

  public BrowseLibraryTool(CoachRows rows, LibraryData library) {
    this.genres = new ListGenresTool(rows, library);
    this.composers = new ListComposersTool(rows, library);
    this.keys = new ListKeysTool(library);
  }

  @Override
  public String name() {
    return "browse_library";
  }

  @Override
  public Object execute(GrantPrincipal principal, Map<String, Object> arguments) {
    String facet = new CoachArgs(arguments).string("facet");
    return switch (facet == null ? "" : facet) {
      case "genres" -> genres.execute(principal, arguments);
      case "composers" -> composers.execute(principal, arguments);
      case "keys" -> keys.execute(principal, arguments);
      default -> throw CoachToolException.invalidArgument("facet is genres, composers or keys.");
    };
  }
}
