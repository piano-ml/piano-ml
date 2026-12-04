package org.pianoml.backend.service;

import lombok.extern.slf4j.Slf4j;
import org.pianoml.backend.entity.Score;
import org.pianoml.backend.entity.SystemUsers;
import org.pianoml.backend.entity.User;
import org.pianoml.backend.mail.MailSender;
import org.pianoml.backend.mail.ScoreReadyMail;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

/**
 * Emails the owner of a score imported from a PDF or an image (a workload, minutes long) once it is ready, in
 * their language, with a link to the score and one to delete it if music recognition made a mess of it.
 * Sending is best effort: a failure is logged, the import stays done.
 */
@Slf4j
@Service
public class ScoreReadyNotifier {

  private final ScoreReadyMail mail;
  private final MailSender mailSender;
  private final SupportedLocales supportedLocales;
  private final String siteUrl;

  public ScoreReadyNotifier(ScoreReadyMail mail, MailSender mailSender, SupportedLocales supportedLocales,
                            @Value("${site.url:https://pianoml.org}") String siteUrl) {
    this.mail = mail;
    this.mailSender = mailSender;
    this.supportedLocales = supportedLocales;
    this.siteUrl = siteUrl.replaceAll("/+$", "");
  }

  public void scoreReady(Score score) {
    User owner = score.getOwner();
    if (owner == null || owner.getEmail() == null || SystemUsers.JUNK_ID.equals(owner.getId())) return;
    String locale = supportedLocales.match(owner.getLocale()).orElse(supportedLocales.fallback());
    String base = base(locale);
    ScoreReadyMail.Message message = mail.render(locale, owner.getName(), score.getTitle(),
      base + "/score/" + score.getImmutableSlug(), base + "/account/score/edit/" + score.getId());
    try {
      mailSender.send(owner.getEmail(), message.subject(), message.html(), message.text());
      log.info("Score ready email sent for score {} to account {}", score.getId(), owner.getId());
    } catch (RuntimeException e) {
      log.warn("Score ready email for score {} not sent: {}", score.getId(), e.getMessage());
    }
  }

  /** The site in a language: {@code https://pianoml.org} or {@code https://pianoml.org/fr}. */
  private String base(String locale) {
    String prefix = supportedLocales.pathPrefix(locale);
    return siteUrl + (prefix.isEmpty() ? "" : "/" + prefix);
  }
}
