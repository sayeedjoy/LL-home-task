import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type {
  DocumentSummary,
  ExtractionStatus,
  ModelChoice,
  ReviewRequest,
} from "@app/shared"

import { ApiRequestError, api } from "@/lib/api"

/** Poll every 2 s while extraction is in flight, and stop once it is terminal. */
const POLL_MS = 2000

export function isInFlight(status: ExtractionStatus): boolean {
  return status === "queued" || status === "extracting"
}

export const keys = {
  documents: ["documents"] as const,
  document: (id: string, version?: number) =>
    ["documents", id, version ?? "current"] as const,
  models: ["models"] as const,
}

export function useDocuments() {
  return useQuery({
    queryKey: keys.documents,
    queryFn: api.listDocuments,
    refetchInterval: (query) =>
      query.state.data?.some((d: DocumentSummary) =>
        isInFlight(d.currentVersion.status)
      )
        ? POLL_MS
        : false,
  })
}

export function useDocument(id: string, version?: number) {
  return useQuery({
    queryKey: keys.document(id, version),
    queryFn: () => api.getDocument(id, version),
    refetchInterval: (query) => {
      const data = query.state.data
      return data && isInFlight(data.version.status) ? POLL_MS : false
    },
  })
}

export function useModels() {
  return useQuery({
    queryKey: keys.models,
    queryFn: api.models,
    staleTime: 10 * 60 * 1000,
  })
}

function useInvalidateDocuments() {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: keys.documents })
}

export function useUploadDocument() {
  const invalidate = useInvalidateDocuments()
  return useMutation({ mutationFn: api.uploadDocument, onSuccess: invalidate })
}

export function useUploadVersion(id: string) {
  const invalidate = useInvalidateDocuments()
  return useMutation({
    mutationFn: (input: { file: File; model?: ModelChoice }) =>
      api.uploadVersion(id, input),
    onSuccess: invalidate,
  })
}

export function useRetry(id: string) {
  const invalidate = useInvalidateDocuments()
  return useMutation({
    mutationFn: (model?: ModelChoice) => api.retry(id, model),
    onSuccess: invalidate,
  })
}

export function useReview() {
  const invalidate = useInvalidateDocuments()
  return useMutation({
    mutationFn: (input: { valueId: string; body: ReviewRequest }) =>
      api.review(input.valueId, input.body),
    onSuccess: invalidate,
    onError: (error) => {
      if (error instanceof ApiRequestError && error.code === "VERSION_READ_ONLY")
        return invalidate()
    },
  })
}
