package org.pianoml.backend.mail;

import org.springframework.stereotype.Component;
import org.springframework.web.util.HtmlUtils;

import java.util.Properties;

/**
 * The email telling a user their score imported from a PDF or an image is ready, in the account's language:
 * texts from {@code mail/score-ready.<code>.properties} (UTF-8), English when a language has no file.
 * It links straight to the score, warns that music recognition makes mistakes, and asks to delete the score when
 * the result is junk, since scores are public.
 */
@Component
public class ScoreReadyMail {

  static final MailTexts TEXTS = new MailTexts("score-ready");

  public record Message(String subject, String html, String text) {}

  /**
   * @param scoreLink  the score's page
   * @param deleteLink the page where its owner edits (and can delete) it
   */
  public Message render(String locale, String name, String title, String scoreLink, String deleteLink) {
    Properties t = TEXTS.get(locale);
    String subject = t.getProperty("subject").replace("{title}", title);
    String greeting = t.getProperty("greeting").replace("{name}", name);
    String intro = t.getProperty("intro").replace("{title}", title);
    String text = String.join("\n",
      greeting, "",
      intro, "",
      t.getProperty("button") + ":", scoreLink, "",
      t.getProperty("ocr"), "",
      t.getProperty("junk"),
      t.getProperty("delete") + ":", deleteLink, "",
      t.getProperty("thanks"), "",
      "— PianoML");
    String score = HtmlUtils.htmlEscape(scoreLink);
    String html = """
      <!doctype html>
      <html lang="%s"><body style="margin:0;padding:24px;background:#f5f5f4;font-family:Helvetica,Arial,sans-serif;color:#1c1917">
      <div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:8px;padding:32px">
      <p style="margin:0 0 16px;font-size:16px">%s</p>
      <p style="margin:0 0 24px;font-size:16px;line-height:1.5">%s</p>
      <p style="margin:0 0 12px;text-align:center"><a href="%s" style="display:inline-block;background:#1c1917;color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:6px;font-size:16px">%s</a></p>
      <p style="margin:0 0 24px;font-size:13px;text-align:center;word-break:break-all"><a href="%s" style="color:#57534e">%s</a></p>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#44403c">%s</p>
      <p style="margin:0 0 8px;font-size:14px;line-height:1.5;color:#44403c">%s</p>
      <p style="margin:0 0 24px;font-size:14px"><a href="%s" style="color:#b91c1c">%s</a></p>
      <p style="margin:0 0 24px;font-size:14px;color:#44403c">%s</p>
      <p style="margin:0;font-size:13px;color:#57534e">— PianoML</p>
      </div></body></html>
      """.formatted(
        HtmlUtils.htmlEscape(locale), HtmlUtils.htmlEscape(greeting), HtmlUtils.htmlEscape(intro),
        score, HtmlUtils.htmlEscape(t.getProperty("button")), score, score,
        HtmlUtils.htmlEscape(t.getProperty("ocr")), HtmlUtils.htmlEscape(t.getProperty("junk")),
        HtmlUtils.htmlEscape(deleteLink), HtmlUtils.htmlEscape(t.getProperty("delete")),
        HtmlUtils.htmlEscape(t.getProperty("thanks")));
    return new Message(subject, html, text);
  }
}
