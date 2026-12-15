import type { Prisma } from '@prisma/client'

export const postRevisionFields = {
  brief: { label: '前言' },
  content: { label: '內文' },
} as const satisfies Partial<Record<keyof Prisma.PostSelect, { label: string }>>

export type PostRevisionField = keyof typeof postRevisionFields
export type PostFieldRevisions = Partial<Record<PostRevisionField, number>>

export const checkLatestPostRevisionLabel = '檢查新版'

// Use the same button label in the form and in conflict messages.
export function compareSavedFieldLabel(label: string) {
  return `比較已儲存的${label}`
}

const fields = Object.keys(postRevisionFields) as PostRevisionField[]

export const postRevisionSelect = Object.fromEntries(
  fields.map((field) => [field, true])
) as Record<PostRevisionField, true>

// After reviewing a newer value for content, the form sends its revision as contentBaseRevision.
export const postRevisionInputs = Object.fromEntries(
  fields.map((field) => [field, `${field}BaseRevision`])
) as Record<PostRevisionField, string>
