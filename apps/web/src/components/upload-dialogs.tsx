import { useState, type FormEvent, type ReactElement } from "react"
import { useNavigate } from "react-router"
import {
  DOCUMENT_TYPES,
  type DocumentType,
  type ModelChoice,
} from "@app/shared"
import {
  FileCheckCornerIcon,
  FilePlus2Icon,
  FileUpIcon,
  OctagonXIcon,
  UploadIcon,
} from "lucide-react"

import { DocumentTypeIcon } from "@/components/document-type"
import { ModelPicker } from "@/components/model-picker"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { ApiRequestError } from "@/lib/api"
import { DOCUMENT_TYPE_LABEL } from "@/lib/format"
import { useUploadDocument, useUploadVersion } from "@/lib/queries"

const MAX_PDF_BYTES = 10 * 1024 * 1024

function checkPdf(file: File | null): string | null {
  if (!file) return "Choose a PDF to upload."
  if (
    file.type &&
    file.type !== "application/pdf" &&
    !/\.pdf$/i.test(file.name)
  ) {
    return "Only PDF files can be extracted."
  }
  if (file.size > MAX_PDF_BYTES) return "The PDF must be 10 MB or smaller."
  return null
}

function PdfField({
  file,
  onChange,
  error,
}: {
  file: File | null
  onChange: (file: File | null) => void
  error: string | null
}) {
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor="pdf-file">PDF</FieldLabel>
      <InputGroup>
        <InputGroupInput
          id="pdf-file"
          type="file"
          accept="application/pdf,.pdf"
          aria-invalid={error ? true : undefined}
          className="cursor-pointer file:mr-2 file:cursor-pointer"
          onChange={(e) => onChange(e.currentTarget.files?.[0] ?? null)}
        />
        <InputGroupAddon>
          {/* Arrow while empty, check once a file is chosen: state you can read at a glance. */}
          {file ? (
            <FileCheckCornerIcon
              aria-hidden="true"
              className="text-foreground"
            />
          ) : (
            <FileUpIcon aria-hidden="true" />
          )}
        </InputGroupAddon>
      </InputGroup>
      {error ? (
        <FieldError>{error}</FieldError>
      ) : (
        <FieldDescription>
          {file
            ? `${file.name}, ${(file.size / 1024).toFixed(0)} KB`
            : "Up to 10 MB."}
        </FieldDescription>
      )}
    </Field>
  )
}

function ModelField({
  value,
  onChange,
}: {
  value: ModelChoice | undefined
  onChange: (value: ModelChoice) => void
}) {
  return (
    <Field>
      <FieldLabel htmlFor="model-picker">Extraction model</FieldLabel>
      <ModelPicker id="model-picker" value={value} onChange={onChange} />
    </Field>
  )
}

function RequestError({ error }: { error: unknown }) {
  if (!error) return null
  const message =
    error instanceof ApiRequestError
      ? error.message
      : "The API couldn't be reached. Try again."
  const title =
    error instanceof ApiRequestError && error.code === "VERSION_IN_PROGRESS"
      ? "A version is still being extracted"
      : "Upload failed"
  return (
    <Alert variant="destructive">
      <OctagonXIcon />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  )
}

function SubmitButton({ pending, label }: { pending: boolean; label: string }) {
  return (
    <Button type="submit" disabled={pending}>
      {pending ? (
        <Spinner data-icon="inline-start" />
      ) : (
        <UploadIcon data-icon="inline-start" />
      )}
      {label}
    </Button>
  )
}

export function UploadDocumentDialog({ trigger }: { trigger?: ReactElement }) {
  const navigate = useNavigate()
  const upload = useUploadDocument()
  const [open, setOpen] = useState(false)
  const [type, setType] = useState<DocumentType>("invoice")
  const [title, setTitle] = useState("")
  const [file, setFile] = useState<File | null>(null)
  const [model, setModel] = useState<ModelChoice | undefined>()
  const [fileError, setFileError] = useState<string | null>(null)

  function reset() {
    setType("invoice")
    setTitle("")
    setFile(null)
    setModel(undefined)
    setFileError(null)
    upload.reset()
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    const problem = checkPdf(file)
    setFileError(problem)
    if (problem || !file) return
    upload.mutate(
      { type, title: title.trim() || undefined, file, model },
      {
        onSuccess: (doc) => {
          setOpen(false)
          reset()
          toast.add({
            title: "Uploaded",
            description: `Extracting "${doc.title}".`,
          })
          void navigate(`/documents/${doc.id}`)
        },
      }
    )
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) reset()
      }}
    >
      <DialogTrigger
        render={
          trigger ?? (
            <Button>
              <FilePlus2Icon data-icon="inline-start" />
              Upload PDF
            </Button>
          )
        }
      />
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="flex flex-col gap-6">
          <DialogHeader>
            <DialogTitle>Upload a document</DialogTitle>
            <DialogDescription>
              Fields are extracted for the document type you choose. Each value
              comes with the quote it was read from.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel id="doc-type-label">Document type</FieldLabel>
              <ToggleGroup
                aria-labelledby="doc-type-label"
                variant="outline"
                spacing={0}
                value={[type]}
                onValueChange={(next) => {
                  const value = next[0]
                  if (
                    value &&
                    (DOCUMENT_TYPES as readonly string[]).includes(value)
                  ) {
                    setType(value as DocumentType)
                  }
                }}
              >
                {DOCUMENT_TYPES.map((t) => (
                  <ToggleGroupItem key={t} value={t} className="px-3">
                    <DocumentTypeIcon type={t} data-icon="inline-start" />
                    {DOCUMENT_TYPE_LABEL[t]}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </Field>
            <PdfField
              file={file}
              error={fileError}
              onChange={(f) => {
                setFile(f)
                setFileError(null)
              }}
            />
            <Field>
              <FieldLabel htmlFor="doc-title">Title</FieldLabel>
              <Input
                id="doc-title"
                value={title}
                placeholder={
                  file
                    ? file.name.replace(/\.pdf$/i, "")
                    : "Defaults to the file name"
                }
                onChange={(e) => setTitle(e.currentTarget.value)}
              />
            </Field>
            <ModelField value={model} onChange={setModel} />
          </FieldGroup>
          <RequestError error={upload.error} />
          <DialogFooter>
            <DialogClose render={<Button variant="outline" type="button" />}>
              Cancel
            </DialogClose>
            <SubmitButton
              pending={upload.isPending}
              label="Upload and extract"
            />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function UploadVersionDialog({
  documentId,
  title,
  nextVersion,
  disabled,
}: {
  documentId: string
  title: string
  nextVersion: number
  disabled: boolean
}) {
  const navigate = useNavigate()
  const upload = useUploadVersion(documentId)
  const [open, setOpen] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [model, setModel] = useState<ModelChoice | undefined>()
  const [fileError, setFileError] = useState<string | null>(null)

  function reset() {
    setFile(null)
    setModel(undefined)
    setFileError(null)
    upload.reset()
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    const problem = checkPdf(file)
    setFileError(problem)
    if (problem || !file) return
    upload.mutate(
      { file, model },
      {
        onSuccess: (doc) => {
          setOpen(false)
          reset()
          toast.add({
            title: `Version ${doc.currentVersion.version} uploaded`,
            description:
              "Reviews whose evidence didn't change will carry over.",
          })
          void navigate(`/documents/${documentId}`)
        },
      }
    )
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) reset()
      }}
    >
      <DialogTrigger
        render={
          <Button variant="outline" disabled={disabled}>
            <UploadIcon data-icon="inline-start" />
            New version
          </Button>
        }
      />
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="flex flex-col gap-6">
          <DialogHeader>
            <DialogTitle>Upload version {nextVersion}</DialogTitle>
            <DialogDescription>
              A revised PDF of {title}. Reviewed values whose quote is unchanged
              carry over; only changed values come back for review.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <PdfField
              file={file}
              error={fileError}
              onChange={(f) => {
                setFile(f)
                setFileError(null)
              }}
            />
            <ModelField value={model} onChange={setModel} />
          </FieldGroup>
          <RequestError error={upload.error} />
          <DialogFooter>
            <DialogClose render={<Button variant="outline" type="button" />}>
              Cancel
            </DialogClose>
            <SubmitButton pending={upload.isPending} label="Upload version" />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
