package org.pianoml.backend.config;

import org.springframework.boot.tomcat.servlet.TomcatServletWebServerFactory;
import org.springframework.boot.web.server.WebServerFactoryCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * Tomcat settings Boot has no property for.
 */
@Configuration
public class TomcatConfig {

  /**
   * The most languages Tomcat parses from an {@code Accept-Language} header. Tomcat's default, 10, answers a 500
   * to every request of a browser set up with more languages (each regional variant counts), CORS preflights
   * included: Spring's {@code RequestContextFilter} reads the locale of every request. The header is only used to
   * pick a language ({@code SupportedLocales}); the cap stays, against huge headers.
   */
  static final int MAX_LOCALE_COUNT = 100;

  @Bean
  public WebServerFactoryCustomizer<TomcatServletWebServerFactory> tomcatLocaleCount() {
    return factory -> factory.addConnectorCustomizers(connector -> connector.setMaxLocaleCount(MAX_LOCALE_COUNT));
  }
}
