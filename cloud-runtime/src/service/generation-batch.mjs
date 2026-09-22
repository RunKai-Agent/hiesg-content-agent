export const DEFAULT_GENERATION_BATCH_SIZE = 10;
export const DEFAULT_GENERATION_CONCURRENCY = 6;

export function splitGenerationBatches(items, batchSize = DEFAULT_GENERATION_BATCH_SIZE) {
  const source = Array.isArray(items) ? items.filter(Boolean) : [];
  const size = Math.max(1, Math.min(20, Number(batchSize) || DEFAULT_GENERATION_BATCH_SIZE));
  const batches = [];
  for (let index = 0; index < source.length; index += size) batches.push(source.slice(index, index + size));
  return batches;
}

export async function runGenerationBatch(items, worker, options = {}) {
  const source = Array.isArray(items) ? items.filter(Boolean) : [];
  const concurrency = Math.max(1, Math.min(8, Number(options.concurrency) || DEFAULT_GENERATION_CONCURRENCY));
  const results = new Array(source.length);
  let cursor = 0;
  let stopped = false;
  const signal = options.signal;
  const isStopped = () => stopped || Boolean(signal?.aborted);

  const consume = async () => {
    while (!isStopped()) {
      const index = cursor++;
      if (index >= source.length) return;
      try {
        results[index] = { index, item: source[index], status: "fulfilled", value: await worker(source[index], index) };
      } catch (error) {
        if (error?.name === "AbortError" || isStopped()) stopped = true;
        results[index] = { index, item: source[index], status: "rejected", reason: error };
      }
      options.onSettled?.(results[index], index, source.length);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, source.length) }, consume));
  if (isStopped()) stopped = true;
  return { results: results.filter(Boolean), stopped };
}
