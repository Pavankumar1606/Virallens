import path from 'node:path';
import { env, pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers';
import { config } from '../config.js';
import { logger } from '../lib/logger.js';

/**
 * Embeddings are computed locally with an open-source sentence-transformer
 * (all-MiniLM-L6-v2, 384 dims) via transformers.js. Document text never leaves
 * the server for embedding, and there is no per-request cost or quota.
 *
 * The model (~90 MB) downloads from Hugging Face on first use and is cached in
 * EMBEDDING_CACHE_DIR, or is loaded from EMBEDDING_LOCAL_MODEL_PATH offline.
 */
export interface Embedder {
  embed(texts: string[]): Promise<number[][]>;
}

const BATCH_SIZE = 16;

class LocalEmbedder implements Embedder {
  private extractor: Promise<FeatureExtractionPipeline> | null = null;

  private load(): Promise<FeatureExtractionPipeline> {
    if (!this.extractor) {
      env.cacheDir = path.resolve(config.EMBEDDING_CACHE_DIR);
      if (config.EMBEDDING_LOCAL_MODEL_PATH) {
        env.localModelPath = path.resolve(config.EMBEDDING_LOCAL_MODEL_PATH) + path.sep;
        env.allowRemoteModels = false;
      }
      logger.info({ model: config.EMBEDDING_MODEL }, 'loading embedding model');
      this.extractor = pipeline('feature-extraction', config.EMBEDDING_MODEL, { dtype: 'fp32' }).catch((err) => {
        this.extractor = null;
        throw new Error(`Could not load embedding model ${config.EMBEDDING_MODEL}: ${(err as Error).message}`);
      });
    }
    return this.extractor;
  }

  async embed(texts: string[]): Promise<number[][]> {
    const extractor = await this.load();
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const batch = texts.slice(i, i + BATCH_SIZE);
      const output = await extractor(batch, { pooling: 'mean', normalize: true });
      const list = output.tolist() as number[][];
      for (const v of list) {
        if (v.length !== config.EMBEDDING_DIM) {
          throw new Error(`Embedding dimension ${v.length} does not match EMBEDDING_DIM=${config.EMBEDDING_DIM}`);
        }
        vectors.push(v);
      }
    }
    return vectors;
  }
}

export const embedder: Embedder = new LocalEmbedder();

/** pgvector text format. */
export const toPgVector = (v: number[]): string => `[${v.map((x) => x.toFixed(7)).join(',')}]`;
