/** Types mirroring the backend API responses. */

export interface User {
  id: string;
  email: string;
}

export type DisplayStatus = 'uploaded' | 'processing' | 'indexed' | 'failed' | 'replacing' | 'deleting';

export interface ProcessingNotes {
  pageCount?: number;
  ocrPages?: number[];
  lowConfidenceOcrPages?: number[];
  ocrSkippedPages?: number[];
  emptyPages?: number[];
  tableCount?: number;
  chunkCount?: number;
}

export interface VersionSummary {
  id: string;
  versionNumber: number;
  filename: string;
  sizeBytes: number;
  pageCount: number | null;
  status: 'uploaded' | 'processing' | 'indexed' | 'failed' | 'superseded';
  error: string | null;
  notes: ProcessingNotes;
  createdAt: string;
  processedAt: string | null;
}

export interface DocumentSummary {
  id: string;
  title: string;
  status: DisplayStatus;
  activeVersion: VersionSummary | null;
  pendingVersion: VersionSummary | null;
  lastFailedVersion: VersionSummary | null;
  createdAt: string;
  updatedAt: string;
}

export interface Citation {
  id: number;
  chunkId: string;
  documentId: string;
  versionId: string;
  versionNumber: number;
  documentTitle: string;
  pageStart: number;
  pageEnd: number;
  kind: 'text' | 'table';
  quote: string | null;
  snippet: string | null;
  instructionLike: boolean;
  status: 'current' | 'outdated';
}

export interface AnswerPayload {
  kind: 'answer';
  claims: { text: string; basis: 'direct' | 'interpretation'; citationIds: number[] }[];
  conflicts: { description: string; citationIds: number[] }[];
  citations: Citation[];
  missingInformation: string | null;
  removedClaims: number;
  outdated?: boolean;
}

export interface AbstainPayload {
  kind: 'abstained';
  reason: 'no_documents' | 'no_relevant_passages' | 'model_insufficient_evidence' | 'validation_failed';
  missingInformation: string | null;
  searchedDocuments: number;
}

export interface RedactedPayload {
  kind: 'redacted';
  reason: 'document_deleted';
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  payload: AnswerPayload | AbstainPayload | RedactedPayload | null;
  createdAt: string;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface Account {
  email: string;
  createdAt: string;
  documents: number;
  storageBytes: number;
  conversations: number;
}
