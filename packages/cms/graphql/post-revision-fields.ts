import type { Prisma } from '@prisma/client'

export const postRevisionFields = {
  brief: { label: '前言' },
  content: { label: '內文' },
} as const satisfies Partial<Record<keyof Prisma.PostSelect, { label: string }>>

export type PostRevisionField = keyof typeof postRevisionFields
export type PostFieldRevisions = Partial<Record<PostRevisionField, number>>

export function compareSavedFieldLabel(label: string) {
  return `比較已儲存的${label}`
}

const fields = Object.keys(postRevisionFields) as PostRevisionField[]

export const postRevisionSelect = Object.fromEntries(
  fields.map((field) => [field, true])
) as Record<PostRevisionField, true>

export const postRevisionInputs = Object.fromEntries(
  fields.map((field) => [field, `${field}BaseRevision`])
) as Record<PostRevisionField, string>
