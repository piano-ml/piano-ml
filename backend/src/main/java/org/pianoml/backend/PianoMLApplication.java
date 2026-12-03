package org.pianoml.backend;

import org.pianoml.backend.service.WorkloadProcessingService;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.ConfigurableApplicationContext;

import java.time.Duration;
import java.util.List;

@SpringBootApplication
public class PianoMLApplication {

  public static void main(String[] args) {
    List<String> options = List.of(args);
    if (options.contains("--watch-workloads")) {
      // Long-running worker of self-hosted deployments (docker-compose.yaml, service worker).
      ConfigurableApplicationContext context = SpringApplication.run(PianoMLApplication.class, args);
      Duration interval = context.getEnvironment()
        .getProperty("workload.worker.poll-interval", Duration.class, Duration.ofSeconds(30));
      context.getBean(WorkloadProcessingService.class).watchWorkloads(interval);
    } else if (options.contains("--process-workload")) {
      // Cloud Run job: processes the pending workloads, then exits.
      ConfigurableApplicationContext context = SpringApplication.run(PianoMLApplication.class, args);
      context.getBean(WorkloadProcessingService.class).processAllWorkloads();
    } else {
      SpringApplication.run(PianoMLApplication.class, args);
    }
  }

}
