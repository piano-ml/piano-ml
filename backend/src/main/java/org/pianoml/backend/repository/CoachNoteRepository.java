package org.pianoml.backend.repository;

import org.pianoml.backend.entity.CoachNote;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.UUID;

public interface CoachNoteRepository extends JpaRepository<CoachNote, UUID> {

  List<CoachNote> findByUserIdOrderByCreatedAtDesc(UUID userId, Limit limit);

  @Transactional
  long deleteByIdAndUserId(UUID id, UUID userId);

  @Transactional
  long deleteByUserId(UUID userId);
}
