package org.pianoml.backend.service;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.pianoml.backend.config.LibraryCache;
import org.pianoml.backend.entity.Workload;
import org.pianoml.backend.repository.ScoreRepository;
import org.pianoml.backend.repository.WorkloadRepository;
import software.amazon.awssdk.services.s3.S3Client;

import java.time.Duration;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

/**
 * The self-hosted worker ({@code --watch-workloads}): polls for pending workloads until its thread is interrupted.
 * Each test interrupts the thread from the repository stub, so the following sleep ends the loop.
 */
class WorkloadWatchTest {

  private WorkloadRepository workloadRepository;
  private WorkloadProcessingService processing;

  @BeforeEach
  void setUp() {
    workloadRepository = mock(WorkloadRepository.class);
    processing = spy(new WorkloadProcessingService(workloadRepository, mock(ScoreRepository.class),
      mock(PackService.class), mock(ScoreService.class), mock(LibraryCache.class), mock(ScoreReadyNotifier.class),
      mock(S3Client.class)));
  }

  @AfterEach
  void clearInterrupt() {
    Thread.interrupted();
  }

  private static List<Workload> interruptAndReturn(List<Workload> workloads) {
    Thread.currentThread().interrupt();
    return workloads;
  }

  @Test
  void nothingPending_doesNotProcess_andStopsWhenInterrupted() {
    when(workloadRepository.findPendingWorkloadsOrderedByCreatedAt()).thenAnswer(i -> interruptAndReturn(List.of()));

    processing.watchWorkloads(Duration.ofMinutes(1));

    verify(processing, never()).processPendingWorkloads();
    assertThat(Thread.currentThread().isInterrupted()).isTrue();
  }

  @Test
  void pendingWorkloads_areProcessed() {
    when(workloadRepository.findPendingWorkloadsOrderedByCreatedAt())
      .thenAnswer(i -> interruptAndReturn(List.of(new Workload())));
    doReturn(1).when(processing).processPendingWorkloads();

    processing.watchWorkloads(Duration.ofMinutes(1));

    verify(processing).processPendingWorkloads();
  }

  @Test
  void aFailingRound_doesNotStopTheWorker() {
    when(workloadRepository.findPendingWorkloadsOrderedByCreatedAt())
      .thenReturn(List.of(new Workload()))
      .thenAnswer(i -> interruptAndReturn(List.of()));
    doThrow(new IllegalStateException("database down")).when(processing).processPendingWorkloads();

    processing.watchWorkloads(Duration.ZERO);

    verify(workloadRepository, times(2)).findPendingWorkloadsOrderedByCreatedAt();
    verify(processing, times(1)).processPendingWorkloads();
  }
}
