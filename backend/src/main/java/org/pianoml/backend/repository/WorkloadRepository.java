package org.pianoml.backend.repository;

import org.pianoml.backend.entity.Workload;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface WorkloadRepository extends JpaRepository<Workload, Integer> {


  @Query(value = "SELECT * FROM \"pianoml\".workload w WHERE w.status = 'PENDING' ORDER BY w.created_at ASC", nativeQuery = true)
  List<Workload> findPendingWorkloadsOrderedByCreatedAt();

  /**
   * Puts the RUNNING workloads back to PENDING: those a stopped worker left behind (a deploy recreates it
   * mid-OMR), so the next worker processes them again.
   *
   * @return the number of workloads requeued
   */
  @Modifying
  @Transactional
  @Query(value = "UPDATE \"pianoml\".workload SET status = 'PENDING' WHERE status = 'RUNNING'", nativeQuery = true)
  int requeueRunningWorkloads();

  Optional<Workload> findByScoreId(UUID scoreID);
}
