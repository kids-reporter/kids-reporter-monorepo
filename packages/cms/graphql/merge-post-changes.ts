import type { Prisma } from '@prisma/client'

import { sameDraftValue } from './draft-revision'

type EditableFields = Record<string, Prisma.JsonValue>

type FieldConflict = {
  field: string
  base: Prisma.JsonValue
  current: Prisma.JsonValue
  draft: Prisma.JsonValue
}

// Compare the values when editing began (base), the latest saved values (current),
// and only the submitted fields. A submitted null clears the field.
// If the base and current values are both 10 a.m., a draft of 9 a.m. can be saved.
// If the current value is now 11 a.m., submitting 10 a.m. can be an intentional
// restore. Report a conflict so the editor can confirm the overwrite.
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

    if (sameDraftValue(draft, latest)) {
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
