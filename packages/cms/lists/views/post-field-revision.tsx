import { gql, useLazyQuery } from '@keystone-6/core/admin-ui/apollo'
import { useRouter } from '@keystone-6/core/admin-ui/router'
import type {
  FieldController,
  FieldControllerConfig,
  FieldProps,
  JSONValue,
} from '@keystone-6/core/types'
import { Button } from '@keystone-ui/button'
import { Stack } from '@keystone-ui/core'
import { Drawer, DrawerController } from '@keystone-ui/modals'
import { Notice } from '@keystone-ui/notice'
import * as richTextView from '@kids-reporter/cms-core/lib/custom-fields/rich-text-editor/views/index'
import { EditorState } from 'draft-js'
import { type ReactNode, useId, useMemo, useState } from 'react'

import { sameDraftValue } from '../../graphql/draft-revision'
import {
  compareSavedFieldLabel,
  type PostRevisionField,
  postRevisionInputs,
} from '../../graphql/post-revision-fields'
import { DraftComparison } from './post-draft-revision'

type Draft = {
  form: EditorState
  openingValue: JSONValue
  baseRevision: number | null
  reviewed?: { value: JSONValue; revision: number }
}
const nativeController: (
  config: FieldControllerConfig<{ disabledButtons: string[] }>
) => FieldController<EditorState, JSONValue> & {
  disabledButtons: string[]
} = richTextView.controller

function RichTextField({
  field,
  value,
  onChange,
  autoFocus,
}: FieldProps<typeof nativeController>) {
  // Remount the Draft.js editor when the parent replaces its internal value.
  const [editor, setEditor] = useState({ value, key: 0 })
  if (value !== editor.value) {
    setEditor({ value, key: editor.key + 1 })
  }
  return (
    <richTextView.Field
      key={editor.key}
      field={field}
      value={value}
      autoFocus={autoFocus}
      onChange={
        onChange &&
        ((next: EditorState) => {
          setEditor({ value: next, key: editor.key })
          onChange(next)
        })
      }
    />
  )
}

export function controller(config: Parameters<typeof nativeController>[0]) {
  if (!Object.hasOwn(postRevisionInputs, config.path)) {
    throw new Error(`Unsupported Post revision field: ${config.path}`)
  }
  const fieldKey = config.path as PostRevisionField
  const compareQuery = gql`
    query ComparePostField($postId: ID!) {
      post(where: { id: $postId }) {
        baseRevision
        value: ${fieldKey}
      }
    }
  `

  const native = nativeController(config)
  const read = (form: EditorState): JSONValue =>
    native.serialize(form)[fieldKey] ?? null
  const usesSavedValue = (draft: Draft) =>
    draft.reviewed !== undefined &&
    sameDraftValue(read(draft.form), draft.reviewed.value)

  return {
    ...native,
    native,
    compareQuery,
    read,
    usesSavedValue,
    graphqlSelection: `${native.graphqlSelection} baseRevision`,
    defaultValue: {
      form: native.defaultValue,
      openingValue: read(native.defaultValue),
      baseRevision: null,
    },
    deserialize(data: Record<string, unknown>): Draft {
      const form = native.deserialize(data)
      return {
        form,
        openingValue: (data[fieldKey] as JSONValue | undefined) ?? null,
        baseRevision:
          typeof data.baseRevision === 'number' ? data.baseRevision : null,
      }
    },
    validate: (draft: Draft) => native.validate?.(draft.form) ?? true,
    serialize(draft: Draft) {
      const edited = read(draft.form)
      const baseline = draft.reviewed
        ? draft.reviewed.value
        : draft.openingValue
      if (sameDraftValue(edited, baseline)) {
        // Match the opening form value so Keystone omits this discarded edit.
        return { [fieldKey]: draft.openingValue }
      }
      return draft.reviewed
        ? {
            [fieldKey]: edited,
            [postRevisionInputs[fieldKey]]: draft.reviewed.revision,
          }
        : { [fieldKey]: edited }
    },
  }
}

export function Field({
  field,
  value,
  onChange,
  ...props
}: FieldProps<typeof controller>) {
  const { query } = useRouter()
  const resultFieldId = useId()
  const postId = typeof query.id === 'string' ? query.id : undefined
  const [result, setResult] = useState<EditorState | null>(null)
  const [showComparison, setShowComparison] = useState(false)
  const [showValidation, setShowValidation] = useState(false)
  const [compare, { loading, error, data, variables }] = useLazyQuery<
    { post: { baseRevision: number | null; value: JSONValue } | null },
    { postId: string }
  >(field.compareQuery, { fetchPolicy: 'no-cache' })
  const saved = variables?.postId === postId ? data?.post : undefined
  const draftForComparison = useMemo(
    () => (showComparison ? field.read(value.form) : null),
    [field, showComparison, value.form]
  )
  const latest =
    value.baseRevision !== null &&
    typeof saved?.baseRevision === 'number' &&
    saved.baseRevision > value.baseRevision
      ? { revision: saved.baseRevision, value: saved.value }
      : undefined

  const seedResult = (form: EditorState) => {
    // Decoding the draft gives the merge editor its own Draft.js entity keys.
    setResult(
      field.native.deserialize({ id: postId, [field.path]: field.read(form) })
    )
  }

  let comparison: ReactNode
  if (onChange && showComparison && !loading && latest && result) {
    const savedForm = field.native.deserialize({
      id: postId,
      [field.path]: latest.value,
    })
    const apply = (form: EditorState) => {
      // Applying new content starts a new history at the reviewed revision.
      const nextForm = sameDraftValue(field.read(value.form), field.read(form))
        ? value.form
        : EditorState.createWithContent(form.getCurrentContent())
      onChange({
        ...value,
        form: nextForm,
        reviewed: {
          value: field.read(savedForm),
          revision: latest.revision,
        },
      })
      setShowComparison(false)
    }
    const draft = draftForComparison
    const savedValue = latest.value

    comparison = (
      <DrawerController isOpen>
        <Drawer
          title={`比較${field.label}`}
          width="wide"
          actions={{
            confirm: {
              label: '套用到表單',
              action: () => {
                if (field.native.validate?.(result) === false) {
                  setShowValidation(true)
                  return
                }
                apply(result)
              },
            },
            cancel: {
              label: '取消',
              action: () => setShowComparison(false),
            },
          }}
        >
          <Stack gap="xlarge" style={{ paddingBlock: 20 }}>
            <DraftComparison
              saved={savedValue}
              draft={draft}
              revision={latest.revision}
            />
            <RichTextField
              {...props}
              field={{
                ...field.native,
                path: resultFieldId,
                label: '合併結果',
              }}
              value={result}
              onChange={setResult}
              forceValidation={showValidation}
            />
            <div>
              <Button type="button" onClick={() => apply(savedForm)}>
                使用已儲存的{field.label}
              </Button>
            </div>
          </Stack>
        </Drawer>
      </DrawerController>
    )
  }

  return (
    <Stack gap="small">
      <RichTextField
        {...props}
        field={field.native}
        value={value.form}
        onChange={
          onChange
            ? (form) => {
                onChange({ ...value, form })
                if (loading) seedResult(form)
              }
            : undefined
        }
      />
      {onChange && value.baseRevision !== null && postId && (
        <div>
          <Button
            type="button"
            isDisabled={loading}
            onClick={() => {
              seedResult(value.form)
              setShowValidation(false)
              setShowComparison(true)
              void compare({ variables: { postId } })
            }}
          >
            {compareSavedFieldLabel(field.label)}
          </Button>
        </div>
      )}
      {showComparison && error && (
        <Notice tone="negative">{error.message}</Notice>
      )}
      {showComparison && !loading && !error && saved && !latest && (
        <p>開稿版本已是最新版。</p>
      )}
      {value.reviewed && (
        <Notice tone="active">
          {field.usesSavedValue(value)
            ? `已採用已儲存的${field.label}，${field.label}無需再儲存。`
            : `已套用${field.label}合併結果，按 Save 儲存文章。`}
        </Notice>
      )}
      {comparison}
    </Stack>
  )
}
