package org.pianoml.backend.mail;

import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.io.InputStream;
import java.util.List;
import java.util.Properties;

import static org.assertj.core.api.Assertions.assertThat;

class ScoreReadyMailTest {

  private static List<String> siteLocales() throws IOException {
    Properties properties = new Properties();
    try (InputStream in = ScoreReadyMailTest.class.getResourceAsStream("/i18n.properties")) {
      properties.load(in);
    }
    return List.of(properties.getProperty("i18n.locales").split(","));
  }

  @Test
  void everySiteLanguageHasEveryText() throws IOException {
    Properties english = ScoreReadyMail.TEXTS.load("en");
    assertThat(english).isNotEmpty();
    for (String locale : siteLocales()) {
      Properties texts = ScoreReadyMail.TEXTS.load(locale);
      assertThat(texts.stringPropertyNames()).as(locale).isEqualTo(english.stringPropertyNames());
      texts.forEach((key, value) -> assertThat((String) value).as(locale + " " + key).isNotBlank());
      assertThat(texts.getProperty("greeting")).as(locale).contains("{name}");
      assertThat(texts.getProperty("subject")).as(locale).contains("{title}");
      assertThat(texts.getProperty("intro")).as(locale).contains("{title}");
    }
  }
}
