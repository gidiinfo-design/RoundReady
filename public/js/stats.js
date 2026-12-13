/**
 * Compute aggregate speaker statistics from completed debate history records.
 * @param {Array} historyList
 */
export function computeSpeakerStatistics(historyList = []) {
  const bySpeaker = new Map();
  let totalSpeeches = 0;
  let totalSpokenMs = 0;
  let totalAllottedMs = 0;
  let expiredCount = 0;
  let skippedCount = 0;

  for (const debate of historyList) {
    for (const spk of debate.speakers || []) {
      totalSpeeches += 1;
      const elapsed = Number(spk.elapsedMs) || 0;
      const allotted = Number(spk.allottedMs) || 0;
      totalSpokenMs += elapsed;
      totalAllottedMs += allotted;
      if (spk.outcome === 'expired') expiredCount += 1;
      if (spk.outcome === 'skipped') skippedCount += 1;

      const key = String(spk.name || 'Speaker').trim();
      const existing = bySpeaker.get(key) || {
        name: key,
        speeches: 0,
        totalElapsedMs: 0,
        totalAllottedMs: 0,
        expiredCount: 0,
        skippedCount: 0,
      };
      existing.speeches += 1;
      existing.totalElapsedMs += elapsed;
      existing.totalAllottedMs += allotted;
      if (spk.outcome === 'expired') existing.expiredCount += 1;
      if (spk.outcome === 'skipped') existing.skippedCount += 1;
      bySpeaker.set(key, existing);
    }
  }

  const speakers = Array.from(bySpeaker.values())
    .map((entry) => ({
      ...entry,
      avgElapsedMs: entry.speeches > 0 ? Math.round(entry.totalElapsedMs / entry.speeches) : 0,
      utilizationPct:
        entry.totalAllottedMs > 0
          ? Math.round((entry.totalElapsedMs / entry.totalAllottedMs) * 100)
          : 0,
    }))
    .sort((a, b) => b.speeches - a.speeches || b.totalElapsedMs - a.totalElapsedMs);

  return {
    totalDebates: historyList.length,
    totalSpeeches,
    totalSpokenMs,
    totalAllottedMs,
    avgSpeechMs: totalSpeeches > 0 ? Math.round(totalSpokenMs / totalSpeeches) : 0,
    overallUtilizationPct:
      totalAllottedMs > 0 ? Math.round((totalSpokenMs / totalAllottedMs) * 100) : 0,
    expiredCount,
    skippedCount,
    speakers,
  };
}
