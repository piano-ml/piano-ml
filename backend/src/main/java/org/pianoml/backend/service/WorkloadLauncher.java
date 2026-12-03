package org.pianoml.backend.service;

import java.util.concurrent.CompletableFuture;

/**
 * Starts the processing of a workload (PDF or image OMR) once it is saved as PENDING.
 *
 * <p>Chosen by {@code workload.launcher}: {@code cloud-run} (default, {@link CloudRunJobService}) runs a Cloud Run
 * job; {@code queue} ({@link QueuedWorkloadLauncher}) starts nothing and leaves the workload to a long-running
 * worker ({@code --watch-workloads}, the {@code worker} service of docker-compose.yaml).
 */
public interface WorkloadLauncher {

  /**
   * @return completes with an identifier of the started processing, or with null when it could not be started
   *     (the caller then marks the workload FAILED)
   */
  CompletableFuture<String> executeJob(String scoreId, String s3Key);
}
