package org.pianoml.backend.service;

import org.pianoml.backend.entity.CoachNote;
import org.pianoml.backend.repository.CoachNoteRepository;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

/**
 * The notes AI coaches keep about a student (coach, issue #414): a teacher's notebook, so that the next
 * conversation knows the goals and what was assigned. At most {@link #MAX_NOTES} per user: a new note drops the
 * oldest beyond it.
 */
@Service
public class CoachNoteService {

  public static final int MAX_NOTES = 50;
  public static final int MAX_LENGTH = 500;

  private final CoachNoteRepository notes;
  private final Clock clock;

  public CoachNoteService(CoachNoteRepository notes, Clock clock) {
    this.notes = notes;
    this.clock = clock;
  }

  /** Keeps {@code text} (trimmed, at most MAX_LENGTH characters) for {@code userId}, written by {@code clientName}. */
  @Transactional
  public CoachNote add(UUID userId, String clientName, String text) {
    CoachNote note = new CoachNote();
    note.setId(UUID.randomUUID());
    note.setUserId(userId);
    note.setText(text.strip());
    note.setClientName(clientName.length() > 80 ? clientName.substring(0, 80) : clientName);
    note.setCreatedAt(OffsetDateTime.now(clock));
    notes.save(note);
    List<CoachNote> kept = notes.findByUserIdOrderByCreatedAtDesc(userId, Limit.unlimited());
    if (kept.size() > MAX_NOTES) {
      notes.deleteAll(kept.subList(MAX_NOTES, kept.size()));
    }
    return note;
  }

  /** The newest {@code limit} notes of the user, newest first. */
  public List<CoachNote> latest(UUID userId, int limit) {
    return notes.findByUserIdOrderByCreatedAtDesc(userId, Limit.of(limit));
  }

  public boolean delete(UUID userId, UUID noteId) {
    return notes.deleteByIdAndUserId(noteId, userId) > 0;
  }

  public void deleteAll(UUID userId) {
    notes.deleteByUserId(userId);
  }
}
