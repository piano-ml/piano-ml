package org.pianoml.backend.service;

import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Service;

import java.util.concurrent.CompletableFuture;

/**
 * Leaves the PENDING workload to a worker that polls for them ({@code --watch-workloads}): self-hosted
 * deployments, which have no Cloud Run ({@code workload.launcher=queue}).
 */
@Slf4j
@Service
@ConditionalOnProperty(name = "workload.launcher", havingValue = "queue")
public class QueuedWorkloadLauncher implements WorkloadLauncher {

  @Override
  public CompletableFuture<String> executeJob(String scoreId, String s3Key) {
    log.info("Workload queued for the worker: scoreId={}", scoreId);
    return CompletableFuture.completedFuture("queued");
  }
}
