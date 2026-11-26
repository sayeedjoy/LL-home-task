import type {
  ApiError,
  DocumentDetail,
  DocumentSummary,
  DocumentType,
  ModelCatalog,
  ModelChoice,
  ReviewRequest,
  ValueDto,
} from "@app/shared"

/** Same-origin prefix: nginx (compose) and the Vite dev server both proxy it to the API. */
const BASE = "/api"

export class ApiRequestError extends Error {
  readonly status: number
  readonly body: ApiError | null

  constructor(status: number, body: ApiError | null) {
    super(body?.message ?? `Request failed with status ${status}`)
    this.name = "ApiRequestError"
    this.status = status
    this.body = body
  }

  get code(): string | undefined {
    return this.body?.error
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, init)
  if (!res.ok) {
    const body = await res.json().then(
      (b: unknown) => b as ApiError,
      () => null
    )
    throw new ApiRequestError(res.status, body)
  }
  return (await res.json()) as T
}

function json(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }
}

function uploadForm(file: File, fields: Record<string, string | undefined>) {
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) {
    if (value) form.append(key, value)
  }
  // The file goes last so the API has read every text field when it reaches it.
  form.append("file", file)
  return form
}

export const api = {
  listDocuments: () => request<DocumentSummary[]>("/documents"),

  getDocument: (id: string, version?: number) =>
    request<DocumentDetail>(
      version === undefined
        ? `/documents/${id}`
        : `/documents/${id}/versions/${version}`
    ),

  uploadDocument: (input: {
    type: DocumentType
    title?: string
    file: File
    model?: ModelChoice
  }) =>
    request<DocumentDetail>("/documents", {
      method: "POST",
      body: uploadForm(input.file, {
        type: input.type,
        title: input.title,
        provider: input.model?.provider,
        model: input.model?.model,
      }),
    }),

  uploadVersion: (id: string, input: { file: File; model?: ModelChoice }) =>
    request<DocumentDetail>(`/documents/${id}/versions`, {
      method: "POST",
      body: uploadForm(input.file, {
        provider: input.model?.provider,
        model: input.model?.model,
      }),
    }),

  retry: (id: string, model?: ModelChoice) =>
    request<DocumentDetail>(`/documents/${id}/retry`, json(model ?? {})),

  review: (valueId: string, body: ReviewRequest) =>
    request<ValueDto>(`/values/${valueId}/review`, json(body)),

  models: () => request<ModelCatalog>("/models"),
}
