import { gql, useLazyQuery } from '@keystone-6/core/admin-ui/apollo'
import { useRouter } from '@keystone-6/core/admin-ui/router'
import type { FieldControllerConfig, FieldProps } from '@keystone-6/core/types'
import { Button } from '@keystone-ui/button'
import { Stack, useTheme } from '@keystone-ui/core'
import { FieldContainer, FieldLabel } from '@keystone-ui/fields'
import { AlertTriangleIcon } from '@keystone-ui/icons/icons/AlertTriangleIcon'
import { Drawer, DrawerController } from '@keystone-ui/modals'
import { Notice } from '@keystone-ui/notice'
import { useState } from 'react'

import { checkLatestPostRevisionLabel } from '../../graphql/post-revision-fields'

type ForceSave = {
  revision: number
  updatedAt: string | null
}

type RevisionValue = {
  baseRevision: number | null
  forceSave?: ForceSave
}

const latestPostRevision = gql`
  query LatestPostRevision($id: ID!) {
    post(where: { id: $id }) {
      baseRevision
      updatedAt
    }
  }
`

export function controller({ path, label }: FieldControllerConfig) {
  return {
    path,
    label,
    description: null,
    graphqlSelection: path,
    defaultValue: { baseRevision: null } satisfies RevisionValue,
    deserialize: (data: Record<string, unknown>): RevisionValue => {
      const revision = data[path]
      return { baseRevision: typeof revision === 'number' ? revision : null }
    },
    serialize: ({ baseRevision, forceSave }: RevisionValue) => {
      if (baseRevision === null) return {}
      return forceSave ? { baseRevision, forceSave } : { baseRevision }
    },
  }
}

export function Field({
  field,
  value,
  onChange,
}: FieldProps<typeof controller>) {
  const { colors, radii, spacing, tones, typography } = useTheme()
  const { query } = useRouter()
  const postId = typeof query.id === 'string' ? query.id : undefined
  const { baseRevision, forceSave } = value
  const [showConfirmation, setShowConfirmation] = useState(false)
  const [checkLatest, { data, error, loading, variables }] = useLazyQuery<
    { post: { baseRevision: number | null; updatedAt: string | null } | null },
    { id: string }
  >(latestPostRevision, { fetchPolicy: 'no-cache' })
  const latest = variables?.id === postId ? data?.post : undefined
  const latestRevision = latest?.baseRevision
  const canCheckLatest = onChange && postId && baseRevision !== null

  return (
    <FieldContainer>
      <FieldLabel>{field.label}</FieldLabel>
      <Stack gap="small">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: spacing.small,
          }}
        >
          {baseRevision !== null && (
            <span
              style={{
                padding: `2px ${spacing.small}px`,
                borderRadius: radii.small,
                background: tones.passive.tint[0],
                fontSize: typography.fontSize.small,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {baseRevision}
            </span>
          )}
          {canCheckLatest && (
            <>
              <Button
                type="button"
                size="small"
                tone="active"
                weight="light"
                isDisabled={loading}
                onClick={() => {
                  if (forceSave) onChange({ baseRevision })
                  setShowConfirmation(true)
                  void checkLatest({ variables: { id: postId } })
                }}
              >
                {checkLatestPostRevisionLabel}
              </Button>
              {forceSave && (
                <>
                  <span
                    role="status"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: spacing.xsmall,
                      color: colors.foregroundDim,
                      fontSize: typography.fontSize.small,
                    }}
                  >
                    <AlertTriangleIcon
                      size="small"
                      color={tones.warning.foreground[0]}
                    />
                    已確認第 {forceSave.revision} 版，請按 Save
                  </span>
                  <Button
                    type="button"
                    size="small"
                    onClick={() => onChange({ baseRevision })}
                  >
                    取消強制儲存
                  </Button>
                </>
              )}
            </>
          )}
        </div>
        {canCheckLatest &&
          showConfirmation &&
          !loading &&
          (error || !latest || latestRevision == null ? (
            <Notice tone="negative">無法取得已儲存的版本，請再試一次。</Notice>
          ) : latestRevision <= baseRevision ? (
            <p>目前沒有比編輯基準更新的版本，請直接按 Save。</p>
          ) : (
            <DrawerController isOpen>
              <Drawer
                title="確認強制儲存"
                actions={{
                  confirm: {
                    label: '確認覆寫',
                    action: () => {
                      onChange({
                        baseRevision,
                        forceSave: {
                          revision: latestRevision,
                          updatedAt: latest.updatedAt,
                        },
                      })
                      setShowConfirmation(false)
                    },
                  },
                  cancel: {
                    label: '取消',
                    action: () => setShowConfirmation(false),
                  },
                }}
              >
                <p>目前已儲存的是第 {latestRevision} 版。</p>
                <p>
                  確認後按
                  Save，會以你的修改更新這次送出的所有欄位，可能覆寫他人已儲存的變更。
                </p>
              </Drawer>
            </DrawerController>
          ))}
      </Stack>
    </FieldContainer>
  )
}
