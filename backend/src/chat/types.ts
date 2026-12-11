/** Shapes stored in messages.payload and returned by the chat API. */

export interface Citation {
  /** 1-based number shown in the answer, e.g. [1]. */
  id: number;
  chunkId: string;
  documentId: string;
  versionId: string;
  versionNumber: number;
  documentTitle: string;
  pageStart: number;
  pageEnd: number;
  kind: 'text' | 'table';
  /** Exact text the model quoted; verified to occur in the passage. */
  quote: string | null;
  /** The full retrieved passage (null once the version/document is gone). */
  snippet: string | null;
  /** The passage contains text that looks like instructions to an AI. */
  instructionLike: boolean;
  status: 'current' | 'outdated';
}

export interface AnswerClaim {
  text: string;
  /** direct = stated in the source; interpretation = inferred from it. */
  basis: 'direct' | 'interpretation';
  citationIds: number[];
}

export interface AnswerConflict {
  description: string;
  citationIds: number[];
}

export interface AnswerPayload {
  kind: 'answer';
  claims: AnswerClaim[];
  conflicts: AnswerConflict[];
  citations: Citation[];
  missingInformation: string | null;
  /** Claims dropped by validation because their evidence didn't check out. */
  removedClaims: number;
  outdated?: boolean;
}

export interface AbstainPayload {
  kind: 'abstained';
  reason: 'no_documents' | 'no_relevant_passages' | 'model_insufficient_evidence' | 'validation_failed';
  missingInformation: string | null;
  /** Documents that were searched (titles only). */
  searchedDocuments: number;
}

export interface RedactedPayload {
  kind: 'redacted';
  reason: 'document_deleted';
}

export type MessagePayload = AnswerPayload | AbstainPayload | RedactedPayload;
