package org.pianoml.backend.mail;

import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.Properties;
import java.util.concurrent.ConcurrentHashMap;

/**
 * The texts of one email in every language: {@code mail/<name>.<code>.properties} (UTF-8), English when a
 * language has no file.
 */
class MailTexts {

  static final String FALLBACK = "en";

  private final String name;
  private final Map<String, Properties> texts = new ConcurrentHashMap<>();

  MailTexts(String name) {
    this.name = name;
  }

  Properties get(String locale) {
    Properties t = texts.computeIfAbsent(locale, this::load);
    return t.isEmpty() ? texts.computeIfAbsent(FALLBACK, this::load) : t;
  }

  /** The texts of a language; empty when it has no file. */
  Properties load(String locale) {
    Properties properties = new Properties();
    try (InputStream in = MailTexts.class.getResourceAsStream("/mail/" + name + "." + locale + ".properties")) {
      if (in != null) properties.load(new InputStreamReader(in, StandardCharsets.UTF_8));
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
    return properties;
  }
}
