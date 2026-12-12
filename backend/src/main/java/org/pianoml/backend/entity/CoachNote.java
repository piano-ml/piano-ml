package org.pianoml.backend.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.Data;

import java.time.OffsetDateTime;
import java.util.UUID;

/**
 * A note an AI coach keeps about its student (coach, issue #414): written through MCP by the access
 * {@code clientName}, read back by later conversations, listed and deleted on the account page.
 */
@Entity
@Table(name = "coach_note", schema = "pianoml")
@Data
public class CoachNote {

  @Id
  private UUID id;

  @Column(name = "user_id", nullable = false)
  private UUID userId;

  @Column(nullable = false, length = 500)
  private String text;

  @Column(name = "client_name", nullable = false, length = 80)
  private String clientName;

  @Column(name = "created_at", nullable = false)
  private OffsetDateTime createdAt;
}
