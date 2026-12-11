import type { Prisma } from '@prisma/client'

import { sameDraftValue } from './draft-revision'

type EditableFields = Record<string, Prisma.JsonValue>

type FieldConflict = {
  field: string
  base: Prisma.JsonValue
  current: Prisma.JsonValue
  draft: Prisma.JsonValue
}

// Snapshots contain the same editable fields. Submitted changes contain only
// edited fields, with null representing an explicit clear.
export function mergePostChanges(
  base: EditableFields,
  current: EditableFields,
  submittedChanges: EditableFields
) {
  const changes: Array<[string, Prisma.JsonValue]> = []
  const conflicts: FieldConflict[] = []

  for (const [field, draft] of Object.entries(submittedChanges)) {
    const original = base[field]
    const latest = current[field]

    if (sameDraftValue(draft, original) || sameDraftValue(draft, latest)) {
      continue
    }

    if (sameDraftValue(original, latest)) {
      changes.push([field, draft])
    } else {
      conflicts.push({ field, base: original, current: latest, draft })
    }
  }

  return { changes: Object.fromEntries(changes), conflicts }
}
