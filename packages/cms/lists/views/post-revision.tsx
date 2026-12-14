import type { FieldControllerConfig, FieldProps } from '@keystone-6/core/types'
import { FieldContainer, FieldLabel } from '@keystone-ui/fields'

export function controller({ path, label }: FieldControllerConfig) {
  return {
    path,
    label,
    description: null,
    graphqlSelection: path,
    defaultValue: null,
    deserialize: (data: Record<string, unknown>) => {
      const revision = data[path]
      return typeof revision === 'number' ? revision : null
    },
    serialize: (revision: number | null) =>
      revision === null ? {} : { baseRevision: revision },
  }
}

export function Field({ field, value }: FieldProps<typeof controller>) {
  return (
    <FieldContainer>
      <FieldLabel>{field.label}</FieldLabel>
      <span>{value}</span>
    </FieldContainer>
  )
}
