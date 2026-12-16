import type { Prisma } from '@prisma/client'
import { GraphQLError } from 'graphql'

import { canUpdatePost } from '../lists/post'
import type { Context } from '../types'
import {
  checkLatestPostRevisionLabel,
  compareSavedFieldLabel,
  type PostRevisionField,
  postRevisionFields,
  postRevisionSelect,
} from './post-revision-fields'

type Snapshot = Prisma.PostGetPayload<{ select: typeof postRevisionSelect }>
type VersionedSnapshot = Snapshot & { revision: number }

function requirePostEditor(context: Context) {
  const session = context.session
  if (!session || !canUpdatePost({ session })) {
    throw new GraphQLError('你沒有編輯這篇文章的權限')
  }
  return session
}

// Lock the post before reading its revision so another versioned save must wait.
async function lockPostForRevision(txContext: Context, postId: number) {
  await txContext.prisma.$queryRaw`
    SELECT "id" FROM "Post" WHERE "id" = ${postId} FOR UPDATE
  `

  return txContext.prisma.post.findUniqueOrThrow({
    where: { id: postId },
    select: { ...postRevisionSelect, revision: true, updatedAt: true },
  })
}

// After the update, advance the revision and store its snapshot in the same transaction.
// On the first versioned save, also keep the original contents as revision 1.
async function recordPostRevision(
  txContext: Context,
  postId: number,
  previous: VersionedSnapshot,
  actorId: number
) {
  const { revision, ...current } = previous
  const { revision: nextRevision, ...snapshot } =
    await txContext.prisma.post.update({
      where: { id: postId },
      data: { revision: { increment: 1 } },
      select: { ...postRevisionSelect, revision: true },
    })

  if (revision === 1) {
    await txContext.prisma.postRevision.createMany({
      data: { postId, revision, snapshot: current },
      skipDuplicates: true,
    })
  }
  await txContext.prisma.postRevision.create({
    data: { postId, revision: nextRevision, actorId, snapshot },
  })

  return nextRevision
}

// List the submitted fields for review. A revision mismatch alone cannot tell
// which of those fields changed in the saved version.
async function postRevisionConflict(
  txContext: Context,
  revision: number,
  fieldsToReview: string[]
) {
  const messages = ['文章已有新版，草稿仍保留。']
  if (fieldsToReview.length > 0) {
    const metadata = (await txContext.graphql
      .run({
        query:
          '{ keystone { adminMeta { list(key: "Post") { fields { path label } } } } }',
      })
      .catch(() => null)) as {
      keystone?: {
        adminMeta?: { list?: { fields: { path: string; label: string }[] } }
      }
    } | null
    const labels = new Map(
      metadata?.keystone?.adminMeta?.list?.fields.map(({ path, label }) => [
        path,
        label,
      ])
    )
    const pending = fieldsToReview.map(
      (field) =>
        postRevisionFields[field as PostRevisionField]?.label ??
        labels.get(field) ??
        field
    )
    messages.push(`待確認的欄位：${pending.join('、')}。`)
  }
  const compareButtons = fieldsToReview
    .filter((field) => Object.hasOwn(postRevisionFields, field))
    .map(
      (field) =>
        `「${compareSavedFieldLabel(postRevisionFields[field as PostRevisionField].label)}」`
    )
  if (compareButtons.length > 0) {
    messages.push(
      `可點選${compareButtons.join('、')}，比對草稿與目前已儲存的內容。`
    )
  }
  messages.push(
    `也可以另開同一篇文章查看最新版。整理好修改後，請點側欄的「${checkLatestPostRevisionLabel}」，確認覆寫後再按 Save。`
  )
  return new GraphQLError(messages.join(''), {
    extensions: {
      code: 'POST_REVISION_CONFLICT',
      currentRevision: revision,
      fieldsToReview,
    },
  })
}

// Lock, check, update, and record a snapshot in one transaction.
// Reject a stale normal save even if a field has reverted to its opening value.
// An applied merge may still include edits from an intermediate revision.
export async function saveVersionedPostUpdate(
  context: Context,
  postId: number,
  {
    baseRevision,
    forceSave,
    changes: submittedChanges,
  }: {
    baseRevision: number
    forceSave?: { revision: number; updatedAt: Date | null } | null
    changes: Record<string, unknown>
  },
  update: (txContext: Context, changes: Record<string, unknown>) => unknown
) {
  const session = requirePostEditor(context)
  return context.transaction(async (txContext) => {
    const { updatedAt, ...current } = await lockPostForRevision(
      txContext,
      postId
    )
    if (forceSave) {
      if (
        current.revision !== forceSave.revision ||
        updatedAt?.getTime() !== forceSave.updatedAt?.getTime()
      ) {
        throw new GraphQLError(
          `文章在你確認後又有更新，草稿仍保留。請再點一次「${checkLatestPostRevisionLabel}」確認。`,
          {
            extensions: {
              code: 'POST_REVISION_CONFLICT',
              currentRevision: current.revision,
            },
          }
        )
      }
      if (Object.keys(submittedChanges).length === 0) {
        throw new GraphQLError('沒有可強制儲存的修改')
      }
    } else if (current.revision !== baseRevision) {
      throw await postRevisionConflict(
        txContext,
        current.revision,
        Object.keys(submittedChanges)
      )
    }

    const updated = await update(txContext, submittedChanges)
    if (!updated || typeof updated !== 'object') {
      throw new GraphQLError('無法儲存文章')
    }
    const revision = await recordPostRevision(
      txContext,
      postId,
      current,
      Number(session.itemId)
    )
    return { ...updated, revision }
  })
}
